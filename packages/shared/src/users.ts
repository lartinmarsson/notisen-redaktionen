import { z } from "zod";
import { IdSchema } from "./common.js";

export const RoleSchema = z.enum(["admin", "member"]);
export type Role = z.infer<typeof RoleSchema>;

export const UserSchema = z.object({
  id: IdSchema,
  name: z.string(),
  email: z.string(),
  role: RoleSchema,
});
export type User = z.infer<typeof UserSchema>;

/** GET /auth/dev-users */
export const DevUsersResponseSchema = z.object({ users: z.array(UserSchema) });
export type DevUsersResponse = z.infer<typeof DevUsersResponseSchema>;

/** POST /auth/dev-login */
export const DevLoginRequestSchema = z.object({ userId: IdSchema });
export type DevLoginRequest = z.infer<typeof DevLoginRequestSchema>;

/** POST /auth/dev-login and GET /auth/me */
export const MeResponseSchema = z.object({ user: UserSchema });
export type MeResponse = z.infer<typeof MeResponseSchema>;

/** GET /users — everyone in the company (colleagues). */
export const UsersResponseSchema = z.object({ users: z.array(UserSchema) });
export type UsersResponse = z.infer<typeof UsersResponseSchema>;
