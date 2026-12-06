import { Suspense } from "react";
import { LiveViewPage } from "@/components/browser/live-view";

export default function Page() {
  return (
    <Suspense>
      <LiveViewPage />
    </Suspense>
  );
}
