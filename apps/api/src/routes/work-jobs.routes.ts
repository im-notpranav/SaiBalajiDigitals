import { prisma } from "../utils/prisma";
import { Router } from "express";
import {
  listJobs,
  getJob,
  createJob,
  updateJob,
  setJobStatus,
  sendBackJob,
  orderOptions,
  dailyBoard,
  weeklyGrid,
  csmOptions,
  overview,
  jobDetails,
  createRoutePlan,
  routeSuggestions,
} from "../controllers/work-jobs.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { ALLOCATION_MANAGER_ROLES } from "../utils/roles";

const router = Router();

router.use(authenticate);
// Writable by the Operation Manager (see field-staff.routes.ts); no denyReadOnlyMutations.
router.use(authorize(...ALLOCATION_MANAGER_ROLES));

router.get("/:id/remarks", async (req,res,next) => {
  try {
    const job_id=Number(req.params.id);
    if(!Number.isSafeInteger(job_id)) return res.sendStatus(400);
    res.json(await prisma.jobRemark.findMany({where:{job_id},orderBy:{id:"desc"}}));
  } catch(error){next(error);}
});
router.post("/:id/remarks", async (req,res,next) => {
  try {
    const user=req.user!;
    const job_id=Number(req.params.id);
    const body=typeof req.body?.body==="string"?req.body.body.trim():"";
    if (!Number.isSafeInteger(job_id) || !body || body.length>1000) return res.status(400).json({message:"Enter a remark of up to 1,000 characters."});
    if(!await prisma.workJob.findUnique({where:{id:job_id},select:{id:true}})) return res.sendStatus(404);
    res.status(201).json(await prisma.jobRemark.create({data:{job_id,body,author_id:user.id,author_name:user.name,
      author_role:user.overseer?(user.overseer as "OPERATIONS_HEAD"):user.role==="OPERATION_MANAGER"?"OPERATION_MANAGER":"ADMIN"}}));
  } catch(error){next(error);}
});

// Fixed paths first, so they are not taken for a job id.
router.get("/order-options", orderOptions);
// Route Plan (D19): several orders for one team on one day.
router.get("/route-suggestions", routeSuggestions);
router.post("/route-plan", createRoutePlan);
router.get("/board", dailyBoard);
router.get("/grid", weeklyGrid);
router.get("/csm-options", csmOptions);
router.get("/overview", overview);

router.get("/", listJobs);
router.post("/", createJob);
router.get("/:id", getJob);
router.get("/:id/details", jobDetails);
router.put("/:id", updateJob);
router.put("/:id/status", setJobStatus);
router.post("/:id/send-back", sendBackJob);

export default router;
