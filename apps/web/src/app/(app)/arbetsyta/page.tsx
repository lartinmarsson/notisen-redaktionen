import { Suspense } from "react";
import { WorkspacePage } from "@/components/files/workspace-page";

export default function Page() {
  return (
    <Suspense>
      <WorkspacePage />
    </Suspense>
  );
}
