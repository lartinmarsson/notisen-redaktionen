"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Send, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { disablePush, enablePush, isExpoIos, isIos, type PushState, pushState, registeredPushDevice } from "@/lib/push";
import { Button, IconButton } from "../ui/button";
import { ErrorText } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { useToast } from "../ui/toast";

const DEVICES_KEY = ["push-devices"] as const;

/** N-01: web push on this device, a test notification, and the person's devices. */
export function PushSection() {
  const qc = useQueryClient();
  const toast = useToast();
  const devices = useQuery({ queryKey: DEVICES_KEY, queryFn: () => api.pushDevices() });
  const [state, setState] = useState<PushState | null>(null);
  const [thisDevice, setThisDevice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);

  const refreshDevices = () => void qc.invalidateQueries({ queryKey: DEVICES_KEY });

  useEffect(() => {
    let alive = true;
    void (async () => {
      const s = await pushState().catch((): PushState => "unsupported");
      if (!alive) return;
      if (s === "on") {
        const id = await registeredPushDevice().catch(() => {
          if (alive) setError("Det gick inte att kontrollera enheten. Kontrollera anslutningen och försök igen.");
          return null;
        });
        if (!alive) return;
        setThisDevice(id);
        setState(id ? "on" : "off");
      } else {
        setState(s);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const turnOn = async () => {
    setBusy(true);
    setTestResult(null);
    setError(null);
    try {
      const res = await enablePush();
      if ("error" in res) {
        setError(res.error);
        setState(await pushState().catch((): PushState => "off"));
      } else {
        setThisDevice(res.deviceId);
        setState("on");
        refreshDevices();
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    setTestResult(null);
    setError(null);
    try {
      await disablePush();
      setThisDevice(null);
      setState("off");
      refreshDevices();
    } finally {
      setBusy(false);
    }
  };

  const test = async (id?: string) => {
    setBusy(true);
    setError(null);
    setTestResult(null);
    try {
      const res = await api.pushTest(id);
      if (id) {
        if (res.sent > 0) setTestResult("Pushtjänsten tog emot testet. Kontrollera att notisen syns på den här enheten.");
        else if (res.removed) {
          setThisDevice(null);
          setState("off");
          setError("Registreringen har gått ut. Slå på pushnotiser igen.");
        } else setError("Testet misslyckades. Försök igen om en stund.");
        return;
      }
      toast.info(
        res.sent > 0
          ? `Testnotisen skickades till ${res.sent} ${res.sent === 1 ? "enhet" : "enheter"}.`
          : "Testnotisen kom inte fram till någon enhet.",
      );
    } catch (err) {
      toast.error(err);
    } finally {
      refreshDevices();
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      if (id === thisDevice) {
        setTestResult(null);
        await disablePush();
        setThisDevice(null);
        setState("off");
      } else {
        await api.removePushDevice(id);
      }
      refreshDevices();
    } catch (err) {
      toast.error(err);
    }
  };

  const list = devices.data?.devices ?? [];

  return (
    <section className="flex flex-col gap-2" data-testid="push-settings">
      <h3 className="text-[14.5px] font-semibold">Pushnotiser på den här enheten</h3>
      <p className="text-[13.5px] text-text-2">
        Notiserna kommer till telefonen eller datorn även när appen är stängd. Samma val och arbetstid som nedan gäller.
      </p>
      {state === null ? (
        <Spinner className="size-4 text-text-3" label="Kontrollerar pushnotiser" />
      ) : state === "ios-install-first" ? (
        <p className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13.5px]" data-testid="push-ios-hint">
          {isExpoIos() && "Expo Go saknar push. Öppna stringer.notisenmedia.se i Safari. "}
          Välj Dela → Lägg till på hemskärmen i Safari. Öppna Stringer från ikonen och slå på push här. Kräver iOS 16.4 eller senare.
        </p>
      ) : state === "unsupported" ? (
        <p className="text-[13.5px] text-text-3">Den här webbläsaren kan inte ta emot pushnotiser.</p>
      ) : state === "denied" ? (
        <p className="text-[13.5px] text-text-3">
          {isIos()
            ? "Öppna Inställningar → Notiser → Stringer på telefonen. Tillåt notiser och öppna appen igen."
            : "Tillåt notiser för Stringer i webbläsarens inställningar och ladda om sidan."}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {state === "on" ? (
            <>
              <span className="flex items-center gap-1.5 text-[13.5px] text-ok" data-testid="push-on">
                <BellRing className="size-3.5" aria-hidden />
                På för den här enheten
              </span>
              <Button size="sm" variant="primary" disabled={busy || !thisDevice} onClick={() => void test(thisDevice!)} data-testid="push-test-here">
                <Send className="size-3.5" aria-hidden />
                Testa på den här enheten
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void turnOff()} data-testid="push-off">
                Stäng av
              </Button>
            </>
          ) : (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void turnOn()} data-testid="push-enable">
              <BellRing className="size-3.5" aria-hidden />
              Slå på
            </Button>
          )}
        </div>
      )}
      <ErrorText error={error} />
      {testResult && <p role="status" className="text-[13.5px] text-text-2">{testResult}</p>}

      {list.length > 0 && (
        <div className="mt-1 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-[13.5px] font-medium text-text-2">Dina enheter</h4>
            {(!thisDevice || list.length > 1) && <Button size="sm" disabled={busy} onClick={() => void test()} data-testid="push-test">
              <Send className="size-3.5" aria-hidden />
              Testa alla
            </Button>}
          </div>
          <ul className="flex flex-col divide-y divide-line rounded-lg border border-line" data-testid="push-devices">
            {list.map((d) => (
              <li key={d.id} className="flex items-center gap-3 px-3 py-2" data-testid="push-device">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[14px] font-medium">
                    {d.label}
                    {d.id === thisDevice && <span className="ml-1.5 text-[12.5px] font-normal text-text-3">(den här enheten)</span>}
                  </span>
                  <span className="text-[13px] text-text-3">
                    {d.failures === 1
                      ? "Kom inte fram senast"
                      : d.failures > 1
                        ? `Kom inte fram de senaste ${d.failures} gångerna`
                      : d.lastOkAt
                        ? `Senast mottagen av pushtjänsten ${formatWhen(d.lastOkAt)}`
                        : `Tillagd ${formatWhen(d.createdAt)}`}
                  </span>
                </div>
                <IconButton label={`Ta bort ${d.label}`} size="sm" onClick={() => void remove(d.id)}>
                  <Trash2 className="size-3.5" aria-hidden />
                </IconButton>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
