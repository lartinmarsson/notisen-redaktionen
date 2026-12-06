import { Suspense } from "react";
import { PendingPage } from "@/components/approvals/pending-page";

export default function Page() {
  // The page reads ?bot= (a filter on one bot).
  return (
    <Suspense>
      <PendingPage />
    </Suspense>
  );
}
