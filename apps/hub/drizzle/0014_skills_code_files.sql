CREATE TABLE "skill_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"skill_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"steps" jsonb NOT NULL,
	"requirements" jsonb NOT NULL,
	"ask_tools" jsonb NOT NULL,
	"enabled" boolean NOT NULL,
	"change" text NOT NULL,
	"restored_from" integer,
	"author" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"steps" jsonb NOT NULL,
	"requirements" jsonb NOT NULL,
	"ask_tools" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "board_triggers" ADD COLUMN "skill_id" uuid;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "files" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "skill_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "skill_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "skill_name" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "skill_version" integer;--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN "skill_id" uuid;--> statement-breakpoint
ALTER TABLE "skill_versions" ADD CONSTRAINT "skill_versions_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "skill_versions_skill_version_uq" ON "skill_versions" USING btree ("skill_id","version");--> statement-breakpoint
CREATE INDEX "skills_bot_idx" ON "skills" USING btree ("bot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skills_bot_name_uq" ON "skills" USING btree ("bot_id",lower("name")) WHERE "skills"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "runs_skill_idx" ON "runs" USING btree ("skill_id");