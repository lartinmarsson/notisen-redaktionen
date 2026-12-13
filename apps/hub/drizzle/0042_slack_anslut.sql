CREATE TABLE "slack_workspace" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"config_token_enc" text NOT NULL,
	"refresh_token_enc" text NOT NULL,
	"expires_at" timestamp with time zone,
	"team_id" text,
	"team_name" text,
	"slack_user_id" text,
	"last_error" text,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_workspace_single" CHECK ("slack_workspace"."id" = 'default')
);
--> statement-breakpoint
CREATE TABLE "slack_apps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"app_id" text NOT NULL,
	"team_id" text,
	"client_id" text NOT NULL,
	"client_secret_enc" text NOT NULL,
	"app_token_enc" text NOT NULL,
	"authorize_url" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"state_hash" text,
	"state_user_id" uuid,
	"state_session_hash" text,
	"state_expires_at" timestamp with time zone,
	"installed_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_apps_bot_id_unique" UNIQUE("bot_id"),
	CONSTRAINT "slack_apps_state_hash_unique" UNIQUE("state_hash")
);
--> statement-breakpoint
ALTER TABLE "slack_workspace" ADD CONSTRAINT "slack_workspace_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_apps" ADD CONSTRAINT "slack_apps_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_apps" ADD CONSTRAINT "slack_apps_state_user_id_users_id_fk" FOREIGN KEY ("state_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_apps" ADD CONSTRAINT "slack_apps_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
