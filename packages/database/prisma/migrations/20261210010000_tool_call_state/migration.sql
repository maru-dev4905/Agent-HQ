-- CreateTable
CREATE TABLE "tool_call_state" (
    "connection_id" TEXT NOT NULL,
    "external_tool_call_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "external_session_id" TEXT,
    "agent_instance_id" TEXT NOT NULL,
    "tool_name" TEXT NOT NULL,
    "server_name" TEXT,
    "status" TEXT NOT NULL,
    "error_code" TEXT,
    "started_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "duration_ms" BIGINT,
    "not_executed_at" TIMESTAMPTZ(3),
    "last_store_sequence" BIGINT NOT NULL,
    "order_keys" JSONB NOT NULL,

    CONSTRAINT "tool_call_state_pkey" PRIMARY KEY ("connection_id","external_tool_call_id")
);

-- CreateIndex
CREATE INDEX "tool_call_state_workspace_id_agent_instance_id_last_store_s_idx" ON "tool_call_state"("workspace_id", "agent_instance_id", "last_store_sequence");

-- CreateIndex
CREATE INDEX "tool_call_state_workspace_id_connection_id_external_session_idx" ON "tool_call_state"("workspace_id", "connection_id", "external_session_id", "last_store_sequence");

-- AddForeignKey
ALTER TABLE "tool_call_state" ADD CONSTRAINT "tool_call_state_connection_id_workspace_id_fkey" FOREIGN KEY ("connection_id", "workspace_id") REFERENCES "connections"("id", "workspace_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tool_call_state" ADD CONSTRAINT "tool_call_state_agent_instance_id_workspace_id_fkey" FOREIGN KEY ("agent_instance_id", "workspace_id") REFERENCES "agent_instances"("id", "workspace_id") ON DELETE RESTRICT ON UPDATE CASCADE;

