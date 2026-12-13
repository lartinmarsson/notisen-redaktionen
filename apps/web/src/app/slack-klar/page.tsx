import { Suspense } from "react";
import { SlackDone } from "@/components/slack/slack-done";

export const metadata = { title: "Slack · Redaktionen" };

/** Where Slack's "Allow" window ends ("Anslut" on a bot): says how it went and closes itself. */
export default function Page() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg p-6">
      <Suspense>
        <SlackDone />
      </Suspense>
    </div>
  );
}
