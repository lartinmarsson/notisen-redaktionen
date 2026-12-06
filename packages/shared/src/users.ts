import { z } from "zod";
import { AuthModeSchema } from "./settings.js";
import { IdSchema, TimestampSchema } from "./common.js";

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

/** GET /users — everyone in the company (colleagues). M7: active people only (admins see everyone in GET /admin/users). */
export const UsersResponseSchema = z.object({ users: z.array(UserSchema) });
export type UsersResponse = z.infer<typeof UsersResponseSchema>;

/**
 * M7: GET /auth/config — public (no login needed): how the login page should sign people in.
 * dev: list GET /auth/dev-users and POST /auth/dev-login. google: send the browser to `loginUrl`
 * (a full-page navigation, not fetch), optionally with ?returnTo=/path.
 */
export const AuthConfigResponseSchema = z.object({
  authMode: AuthModeSchema,
  /** google only: the hub's start address as the browser reaches it (through the app's /api proxy); null in dev. */
  loginUrl: z.string().nullable(),
});
export type AuthConfigResponse = z.infer<typeof AuthConfigResponseSchema>;

/** M7: a person as admins see them (GET /admin/users). */
export const AdminUserSchema = UserSchema.extend({
  /** false: deactivated – cannot sign in, sessions ended, bots take no new work. */
  active: z.boolean(),
  deactivatedAt: TimestampSchema.nullable(),
  lastLoginAt: TimestampSchema.nullable(),
  /** Signed in with Google at least once (the account is linked by Google's id). */
  googleLinked: z.boolean(),
  /** Bots the person owns (archived included). */
  botCount: z.number().int(),
  /** The person's Slack member id (as GET/PUT /admin/users/:id/slack), null when not set. */
  slackMemberId: z.string().nullable(),
  createdAt: TimestampSchema,
});
export type AdminUser = z.infer<typeof AdminUserSchema>;

/** GET /admin/users */
export const AdminUsersResponseSchema = z.object({ users: z.array(AdminUserSchema) });
export type AdminUsersResponse = z.infer<typeof AdminUsersResponseSchema>;

/** POST /admin/users (201), PATCH /admin/users/:id */
export const AdminUserResponseSchema = z.object({ user: AdminUserSchema });
export type AdminUserResponse = z.infer<typeof AdminUserResponseSchema>;

/** POST /admin/users — add a person who may sign in (matched on e-mail at their first Google sign-in). */
export const CreateUserRequestSchema = z.object({
  email: z.email("Ange en giltig e-postadress").max(320),
  name: z.string().trim().min(1, "Namnet är tomt").max(100),
  role: RoleSchema.optional(),
});
export type CreateUserRequest = z.infer<typeof CreateUserRequestSchema>;

/**
 * PATCH /admin/users/:id — any field. `active: false` deactivates at once (sessions end, running tasks
 * stop, no new work); `active: true` reactivates. Changing the e-mail unlinks the Google account.
 * An admin cannot deactivate or demote themselves, and the last active admin cannot be removed.
 */
export const UpdateUserRequestSchema = z.object({
  email: z.email("Ange en giltig e-postadress").max(320).optional(),
  name: z.string().trim().min(1, "Namnet är tomt").max(100).optional(),
  role: RoleSchema.optional(),
  active: z.boolean().optional(),
});
export type UpdateUserRequest = z.infer<typeof UpdateUserRequestSchema>;
