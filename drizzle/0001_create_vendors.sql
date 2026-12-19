CREATE TABLE "vendors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"realm_id" text NOT NULL,
	"quickbooks_id" text NOT NULL,
	"sync_token" text NOT NULL,
	"display_name" text NOT NULL,
	"company_name" text,
	"email" text,
	"active" boolean NOT NULL,
	"quickbooks_updated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vendors_realm_id_quickbooks_id_idx" ON "vendors" USING btree ("realm_id","quickbooks_id");