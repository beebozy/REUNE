CREATE TABLE "idempotency_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"status_code" integer,
	"response_json" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"payload" jsonb NOT NULL,
	"dedupe_key" text,
	"run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"locked_by" text,
	"locked_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jobs_dedupe_key_unique" UNIQUE("dedupe_key"),
	CONSTRAINT "jobs_type_check" CHECK ("jobs"."type" in (
        'EXPIRE_RESERVATION','RECONCILE_PAYMENT','ISSUE_TICKET',
        'CONFIRM_TICKET','REFRESH_TENANT_TOKEN','ALERT'
      )),
	CONSTRAINT "jobs_status_check" CHECK ("jobs"."status" in ('PENDING','RUNNING','SUCCEEDED','FAILED','DEAD')),
	CONSTRAINT "jobs_attempts_check" CHECK ("jobs"."attempts" >= 0),
	CONSTRAINT "jobs_max_attempts_check" CHECK ("jobs"."max_attempts" >= 1 and "jobs"."attempts" <= "jobs"."max_attempts")
);
--> statement-breakpoint
CREATE TABLE "merchant_sdk_locks" (
	"name" text PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"acquired_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "merchant_sdk_locks_version_check" CHECK ("merchant_sdk_locks"."version" >= 0),
	CONSTRAINT "merchant_sdk_locks_expiry_check" CHECK ("merchant_sdk_locks"."expires_at" > "merchant_sdk_locks"."acquired_at")
);
--> statement-breakpoint
CREATE TABLE "merchant_sdk_records" (
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"value" "bytea" NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "merchant_sdk_records_scope_key_pk" PRIMARY KEY("scope","key"),
	CONSTRAINT "merchant_sdk_records_version_check" CHECK ("merchant_sdk_records"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ticket_issuance_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"attempt_no" integer NOT NULL,
	"status" text NOT NULL,
	"tx_hash" "bytea",
	"expected_type_args" "bytea",
	"raw_signed_tx" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_issuance_attempts_number_key" UNIQUE("ticket_id","attempt_no"),
	CONSTRAINT "ticket_issuance_attempts_number_check" CHECK ("ticket_issuance_attempts"."attempt_no" >= 1),
	CONSTRAINT "ticket_issuance_attempts_status_check" CHECK ("ticket_issuance_attempts"."status" in ('BUILT','SIGNED','SUBMITTED','COMMITTED','FAILED')),
	CONSTRAINT "ticket_issuance_attempts_tx_hash_check" CHECK ("ticket_issuance_attempts"."tx_hash" is null or octet_length("ticket_issuance_attempts"."tx_hash") = 32)
);
--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_issuance_attempts" ADD CONSTRAINT "ticket_issuance_attempts_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idempotency_keys_user_scope_key" ON "idempotency_keys" USING btree ("user_id","scope","key");--> statement-breakpoint
CREATE INDEX "idempotency_keys_expiry_idx" ON "idempotency_keys" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "jobs_claim_idx" ON "jobs" USING btree ("status","run_at");--> statement-breakpoint
CREATE INDEX "jobs_type_status_idx" ON "jobs" USING btree ("type","status");--> statement-breakpoint
CREATE INDEX "merchant_sdk_records_scope_idx" ON "merchant_sdk_records" USING btree ("scope");--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_issuance_attempts_one_live" ON "ticket_issuance_attempts" USING btree ("ticket_id") WHERE "ticket_issuance_attempts"."status" in ('BUILT','SIGNED','SUBMITTED');--> statement-breakpoint
CREATE INDEX "ticket_issuance_attempts_status_idx" ON "ticket_issuance_attempts" USING btree ("status","created_at");