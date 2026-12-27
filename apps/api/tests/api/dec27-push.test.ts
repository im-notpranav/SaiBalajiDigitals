import { beforeEach, expect, it, vi } from "vitest";

/** Alerts leave at once, to everyone in the chat, and a slow or failing phone service holds up nobody. */

const { sendNotification } = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ default: { setVapidDetails: vi.fn(), sendNotification } }));
vi.mock("../../src/utils/config", async (original) => ({ ...(await original<object>()), PUSH_ENABLED: true }));

import { pushNotifications } from "../../src/services/push.service";
import { as, makeUser, prisma, uniq } from "./helpers";

const device = (user_id: number) =>
  prisma.pushSubscription.create({ data: { user_id, endpoint: `https://fcm.googleapis.com/fcm/send/${uniq("d")}`, p256dh: "k", auth: "a" } });
const sentTo = (endpoint: string) => sendNotification.mock.calls.filter((c) => c[0].endpoint === endpoint);

beforeEach(() => void sendNotification.mockReset().mockResolvedValue({}));

it("alerts someone who had the chat open a moment ago: the device decides, not the server", async () => {
  const [a, b] = [await makeUser("CSM"), await makeUser("DRIVER")];
  const phone = await device(b.id);
  const room = (await as(a).post("/api/chat/direct").send({ user_id: b.id })).body.id;
  await as(b).get(`/api/chat/rooms/${room}/messages`);
  await as(a).post(`/api/chat/rooms/${room}/messages`).send({ body: "Come now", key: uniq("push-key-") });
  await vi.waitFor(() => expect(sentTo(phone.endpoint)).toHaveLength(1), { timeout: 5_000 });
  const [, payload, options] = sentTo(phone.endpoint)[0]!;
  expect(JSON.parse(payload)).toMatchObject({ title: a.name, body: "Come now", tag: `chat${room}`, chat: room, url: `/go/chat/${room}?alert=1` });
  expect(options).toMatchObject({ urgency: "high", timeout: 10_000 });
});

it("one stuck phone does not hold up the others, a passing failure is tried again, a gone phone is forgotten", async () => {
  const u = await makeUser("CSM");
  const [stuck, flaky, gone] = [await device(u.id), await device(u.id), await device(u.id)];
  const others = await Promise.all(Array.from({ length: 60 }, () => device(u.id)));
  let release = () => {};
  let failed = false;
  sendNotification.mockImplementation((sub: { endpoint: string }) => {
    if (sub.endpoint === stuck.endpoint) return new Promise<void>((r) => (release = r));
    if (sub.endpoint === gone.endpoint) return Promise.reject(Object.assign(new Error("gone"), { statusCode: 410 }));
    if (sub.endpoint === flaky.endpoint && !failed) {
      failed = true;
      return Promise.reject(Object.assign(new Error("busy"), { statusCode: 503 }));
    }
    return Promise.resolve({});
  });
  const all = pushNotifications([{ user_id: u.id, title: "Hi", body: "There" }]);
  await vi.waitFor(() => expect(others.every((d) => sentTo(d.endpoint).length === 1)).toBe(true), { timeout: 900 });
  await vi.waitFor(() => expect(sentTo(flaky.endpoint)).toHaveLength(2), { timeout: 3_000 });
  release();
  await all;
  expect(await prisma.pushSubscription.findUnique({ where: { id: gone.id } })).toBeNull();
  expect(sentTo(gone.endpoint)).toHaveLength(1);
});
