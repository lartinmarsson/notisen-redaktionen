import { z } from "zod";

/** The short code identifies a request. Only the requesting app holds the separate polling secret. */
export const DeviceClientSchema = z.enum(["windows", "macos", "linux", "ios"]);
export type DeviceClient = z.infer<typeof DeviceClientSchema>;
export const DEVICE_CLIENT_NAMES: Record<DeviceClient, string> = {
  windows: "Windows", macos: "Mac", linux: "Linux", ios: "iPhone",
};
export const DeviceStartSchema = z.strictObject({ client: DeviceClientSchema });
export const DeviceSecretSchema = z.strictObject({ deviceSecret: z.string().regex(/^[0-9a-f]{64}$/) });
export const DeviceCodeSchema = z.string().max(20).transform((v) => v.toUpperCase().replace(/[\s-]/g, ""))
  .pipe(z.string().regex(/^[A-HJ-NP-Z2-9]{8}$/, "Ange koden med åtta tecken från appen."));
export const DeviceInspectSchema = z.strictObject({ code: DeviceCodeSchema });
export const DeviceDecisionSchema = z.strictObject({
  code: DeviceCodeSchema, confirmation: z.string().regex(/^[0-9a-f]{64}$/), approve: z.boolean(),
});
export interface DeviceStart {
  code: string;
  deviceSecret: string;
  expiresIn: number;
  interval: number;
}
export interface DeviceRequest {
  client: DeviceClient;
  confirmation: string;
  expiresIn: number;
}
export interface LinkedDevice {
  id: string;
  client: DeviceClient;
  createdAt: string;
  expiresAt: string;
  current: boolean;
}
