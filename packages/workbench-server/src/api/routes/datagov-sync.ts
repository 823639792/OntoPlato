import { Router } from "express";
import { createDatagovSyncReader, type SyncReadRequest } from "../../services/datagov-sync-reader";
export { createDatagovSyncReader, type SyncReadRequest } from "../../services/datagov-sync-reader";
import { z } from "zod";
import { wrap } from "../utils/agent-host";
import { type AuthenticatedRequest, refuseAgentExecution, requireDomainId } from "../../utils/request-identity";
import { HttpError } from "../../utils/errors";

const listQuery = z.object({ page: z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).pipe(z.number().max(100)).optional() }).strict();
const detailQuery = z.object({}).strict();
const batchId = z.string().regex(/^[1-9]\d{0,18}$/).refine(value => BigInt(value) < 2n ** 63n);

export function createDatagovSyncRouter(origin = process.env.DATAGOV_SYNC_READ_ORIGIN, request: SyncReadRequest = fetch) {
  const router = Router();
  const reader = createDatagovSyncReader(origin, request);
  if (!reader) return router;
  function read(req: AuthenticatedRequest, path: string) {
    refuseAgentExecution(req);
    requireDomainId(req);
    return reader!(req.token, path);
  }

  router.get("/releases", wrap(async (req, res) => {
    const { page } = listQuery.parse(req.query);
    const result = await read(req as AuthenticatedRequest, `/releases?page=${page ?? 1}`);
    res.set("Cache-Control", "no-store").json(result);
  }));
  router.get("/releases/:batchId", wrap(async (req, res) => {
    detailQuery.parse(req.query);
    const result = await read(req as AuthenticatedRequest, `/releases/${batchId.parse(req.params.batchId)}`);
    res.set("Cache-Control", "no-store").json(result);
  }));
  return router;
}
