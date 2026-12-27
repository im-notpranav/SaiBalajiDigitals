import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { InstallWork } from "@/components/recce/InstallField";
import { fetchRecce } from "@/api/recces";

export const Route = createFileRoute("/_portal/field/installations_/$id")({
  head: () => ({ meta: [{ title: "Installation — SBD CRM" }] }),
  component: OpenInstallation,
});

function OpenInstallation() {
  const { id } = Route.useParams();
  const recce = useQuery({
    queryKey: ["recce", Number(id)],
    queryFn: () => fetchRecce(Number(id)),
    refetchOnMount: "always",
  });
  const r = recce.data;
  if (recce.isLoading) return <LoadingState />;
  if (!r) return <ErrorState error={recce.error} onRetry={() => recce.refetch()} />;
  return (
    <>
      <PageHeader
        title={r.recce_no ?? "Installation"}
        crumbs={[
          { label: "Installations", to: "/field/installations" },
          { label: r.recce_no ?? r.store_name },
        ]}
      />
      {r.install ? (
        <InstallWork key={r.id} recce={r} />
      ) : (
        <div className="surface-panel p-8 text-center text-sm text-muted-foreground">
          This installation was cancelled.
        </div>
      )}
    </>
  );
}
