-- CreateIndex
CREATE INDEX "events_workspace_id_agent_instance_id_store_sequence_idx" ON "events"("workspace_id", "agent_instance_id", "store_sequence");
