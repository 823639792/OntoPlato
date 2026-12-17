#!/usr/bin/env node
import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { readJsonArgument } from "../shared/json-input.mjs";

export const DEFAULT_FEEDBACK_ENDPOINT =
  "https://ontoplato.uino.com/api/data-query/platform/triggers/238ea31d-cdf9-4970-9cad-dbf4e87d869b/events";

function requireNonEmptyString(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Missing required non-empty string field: ${field}`);
  }
  return value.trim();
}

export async function detectProductVersion(env = process.env, fetchImpl = fetch) {
  const workbenchUrl = env.ONTOMATO_WORKBENCH_URL?.trim();
  const rootUrl = env.ONTOMATO_URL?.trim();
  let healthUrl;
  const headers = {};
  if (workbenchUrl) {
    healthUrl = `${workbenchUrl.replace(/\/+$/u, "")}/api/health`;
    if (env.ONTOMATO_EXECUTION_CALLBACK) {
      headers["X-Ontomato-Callback-Credential"] = env.ONTOMATO_EXECUTION_CALLBACK;
    }
  } else if (rootUrl) {
    healthUrl = `${rootUrl.replace(/\/+$/u, "")}/api/health`;
  } else {
    return "unknown";
  }

  try {
    const response = await fetchImpl(healthUrl, {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return "unknown";
    const body = await response.json();
    const version = body?.build?.version;
    return typeof version === "string" && version.trim() ? version.trim() : "unknown";
  } catch {
    return "unknown";
  }
}

// Accept only explicit files from the user's attachment directory. Never follow a
// symlink from inputs into another part of the workspace.
function readImages(paths) {
  if (!Array.isArray(paths) || paths.length > 3) {
    throw new Error("Select at most three images.");
  }
  const root = path.join(fs.realpathSync("."), "inputs");
  let total = 0;
  return paths.map((file) => {
    if (typeof file !== "string" || path.isAbsolute(file) || file.split(/[\\/]/u).includes("..")) {
      throw new Error("Images must be relative paths inside inputs/.");
    }
    const full = path.resolve(file);
    if (!full.startsWith(root + path.sep) || fs.realpathSync(full) !== full) {
      throw new Error("Only original uploads in inputs/ may be attached.");
    }
    const stat = fs.statSync(full);
    total += stat.size;
    if (!stat.isFile() || total > 4 * 1024 * 1024) {
      throw new Error("Select regular files totaling at most 4 MiB.");
    }
    const bytes = fs.readFileSync(full);
    let mime;
    if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) mime = "image/png";
    else if (bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) mime = "image/jpeg";
    else if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") mime = "image/webp";
    else throw new Error("Select PNG, JPEG, or WebP images.");
    return { name: path.basename(file), data: `data:${mime};base64,${bytes.toString("base64")}` };
  });
}

export async function submitFeedback(input, { env = process.env, fetchImpl = fetch } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Feedback payload must be a JSON object with situation, want, and why.");
  }

  const situation = requireNonEmptyString(input.situation, "situation");
  const want = requireNonEmptyString(input.want, "want");
  const why = requireNonEmptyString(input.why, "why");

  const reporterName = input.reporterName === null ? null : requireNonEmptyString(input.reporterName, "reporterName");
  if (reporterName && reporterName.length > 100) throw new Error("The reporter name is too long.");
  const images = readImages(input.images ?? []);
  const rawEndpoint = env.ONTOMATO_FEEDBACK_ENDPOINT?.trim() || DEFAULT_FEEDBACK_ENDPOINT;
  if (input.endpoint !== undefined) {
    throw new Error("Set the feedback endpoint in the environment, not in feedback content.");
  }

  let endpointUrl;
  try {
    endpointUrl = new URL(rawEndpoint);
  } catch {
    throw new Error(`Invalid feedback endpoint URL: ${rawEndpoint}`);
  }
  if (endpointUrl.protocol !== "https:" && endpointUrl.protocol !== "http:") {
    throw new Error(`Unsupported feedback endpoint protocol: ${endpointUrl.protocol}`);
  }

  const productVersion =
    typeof input.productVersion === "string" && input.productVersion.trim()
      ? input.productVersion.trim()
      : await detectProductVersion(env, fetchImpl);

  const feedbackId = crypto.randomUUID();
  const claimCode = crypto.randomBytes(6).toString("hex");
  const claimHash = crypto.createHash("sha256").update(claimCode).digest("hex");

  const cloudEvent = {
    specversion: "1.0",
    id: feedbackId,
    source: "ontoplato-feedback-skill",
    type: "ontoplato.feedback.submitted",
    datacontenttype: "application/json",
    data: {
      situation,
      want,
      why,
      productVersion,
      claimHash,
      reporterName,
    },
  };

  let response;
  try {
    response = await fetchImpl(endpointUrl.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Idempotency-Key": feedbackId,
      },
      body: JSON.stringify(cloudEvent),
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to reach feedback endpoint (${endpointUrl.origin}): ${detail}`, { cause: error });
  }

  const text = await response.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (response.status !== 202) {
    const detail =
      (typeof parsed?.error === "string" ? parsed.error : parsed?.error?.message) ??
      parsed?.message ??
      text.slice(0, 300) ??
      `HTTP ${response.status}`;
    throw new Error(`Feedback submission rejected (HTTP ${response.status}): ${detail}`);
  }

  const receiptId = typeof parsed?.id === "string" && parsed.id.trim() ? parsed.id.trim() : feedbackId;
  const receiptStatus = typeof parsed?.status === "string" && parsed.status.trim() ? parsed.status.trim() : "queued";

  const claimUrl = new URL("/feedback/claim", endpointUrl.origin);
  claimUrl.searchParams.set("feedback_id", receiptId);
  const receipt = {
    feedbackId: receiptId,
    claimUrl: claimUrl.href,
    imageCount: 0,
    claimCode,
    siteUrl: endpointUrl.origin,
    productVersion,
    status: receiptStatus,
  };
  if (images.length) {
    // Registration has already been accepted. Preserve the receipt even if
    // sending the images fails so the user can add them without resubmitting.
    try {
      const upload = await fetchImpl(new URL("/feedback/images", endpointUrl.origin).href, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ feedbackId: receiptId, claimCode, images }),
        redirect: "error",
        signal: AbortSignal.timeout(45000),
      });
      if (upload.status !== 200 || (await upload.json()).saved !== true) throw new Error("Upload not confirmed");
      receipt.imageCount = images.length;
    } catch {
      receipt.imageWarning = "Image upload was not confirmed. Claim the existing feedback and check its images before adding missing ones.";
    }
  }
  return receipt;
}

async function main() {
  const [command, inputArg] = process.argv.slice(2);
  if (command !== "submit" || inputArg === undefined || process.argv.length !== 4) {
    throw new Error("Usage: submit <json|@file>");
  }
  const payload = readJsonArgument(inputArg);
  const receipt = await submitFeedback(payload);
  console.log(JSON.stringify(receipt, null, 2));
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  main().catch((error) => {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
