import { lookup } from "node:dns/promises";
import { Agent, request as httpRequest } from "node:http";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import { isLoopbackHost } from "./ontology-config.mjs";

const REQUEST_BYTES = 64 * 1024;
const RESPONSE_BYTES = 8 * 1024 * 1024;
const BATCH_SIZE = 16;

// BlockList also matches an IPv4-mapped IPv6 address against the IPv4 rules (ADR 0036).
const privateAddresses = new BlockList();
privateAddresses.addSubnet("10.0.0.0", 8, "ipv4");
privateAddresses.addSubnet("172.16.0.0", 12, "ipv4");
privateAddresses.addSubnet("192.168.0.0", 16, "ipv4");
privateAddresses.addSubnet("fc00::", 7, "ipv6");
const linkLocalAddresses = new BlockList();
linkLocalAddresses.addSubnet("fe80::", 10, "ipv6");

function matches(list, address) {
  const bare = address.replace(/%.*$/s, "");
  const family = isIP(bare);
  return family !== 0 && list.check(bare, family === 6 ? "ipv6" : "ipv4");
}

function unreachable() {
  return new Error("Embedding endpoint could not be reached.");
}

function beforeAbort(promise, signal) {
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    promise.then(resolve, reject);
  });
}

async function lanAddresses(url, signal, lookupImpl) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  let answers;
  try {
    answers = family ? [{ address: host, family }] : await beforeAbort(lookupImpl(host, { all: true }), signal);
  } catch {
    throw unreachable();
  }
  const candidates = answers.filter(({ address }) => !matches(linkLocalAddresses, address));
  if (!candidates.length || !candidates.every(({ address }) => matches(privateAddresses, address))) {
    throw new Error("LAN HTTP embedding endpoint must resolve only to private addresses.");
  }
  return candidates;
}

// The socket may use only the validated addresses, so a second DNS answer cannot redirect the
// request. A new Agent carries no proxy settings, unlike fetch or the global agent.
function postToLan(url, { headers, body, signal }, addresses, requestImpl) {
  const pinned = (_hostname, options, done) => (options.all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family));
  return new Promise((resolve, reject) => {
    const request = requestImpl(url, {
      method: "POST", headers: { ...headers, "Content-Length": Buffer.byteLength(body) }, signal,
      agent: new Agent(), lookup: pinned, autoSelectFamily: true,
    }, (response) => resolve({
      ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode, body: Readable.toWeb(response),
    }));
    request.on("error", reject);
    request.end(body);
  });
}

function invalidResponse() {
  return new Error("invalid embedding response");
}

async function readResponse(response) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of response.body ?? []) {
    bytes += chunk.byteLength;
    if (bytes > RESPONSE_BYTES) throw invalidResponse();
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes)));
}

function orderedVectors(data, count, dimensions) {
  if (!Array.isArray(data) || data.length !== count) throw invalidResponse();
  const vectors = new Array(count);
  for (const item of data) {
    const { index, embedding } = item ?? {};
    if (!Number.isInteger(index) || index < 0 || index >= count || vectors[index] ||
        !Array.isArray(embedding) || embedding.length !== dimensions || !embedding.every(Number.isFinite)) {
      throw invalidResponse();
    }
    const vector = Float32Array.from(embedding);
    const length = Math.hypot(...vector);
    if (!Number.isFinite(length) || length === 0) throw invalidResponse();
    vectors[index] = vector.map((value) => value / length);
  }
  return vectors;
}

export function createEmbeddingAdapter(profile, { fetchImpl = fetch, lookupImpl = lookup, requestImpl = httpRequest, token, timeoutMs = 30_000 } = {}) {
  const { endpoint, model, dimensions, documentPrefix = "", queryPrefix = "" } = profile;
  const url = new URL(endpoint);
  const lanHttp = url.protocol === "http:" && !isLoopbackHost(url.hostname);
  const requestBody = (input) => JSON.stringify({ model, input });

  async function request(body, count) {
    if (lanHttp && token) {
      throw new Error("LAN HTTP embedding cannot use ONTOLOGY_INDEX_EMBEDDING_TOKEN. Unset it, or use an HTTPS or loopback HTTP endpoint.");
    }
    const signal = AbortSignal.timeout(timeoutMs);
    const addresses = lanHttp ? await lanAddresses(url, signal, lookupImpl) : null;
    const headers = { "Content-Type": "application/json", Accept: "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    let response;
    try {
      response = lanHttp
        ? await postToLan(url, { headers, body, signal }, addresses, requestImpl)
        : await fetchImpl(endpoint, { method: "POST", headers, body, redirect: "error", signal });
    } catch {
      throw unreachable();
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error("Embedding request failed: HTTP " + response.status);
    }
    try {
      return orderedVectors((await readResponse(response)).data, count, dimensions);
    } catch {
      throw invalidResponse();
    }
  }

  async function embed(texts, prefix) {
    const result = [];
    let batch = [];
    for (const text of texts) {
      const input = prefix + text;
      if (Buffer.byteLength(requestBody([input])) > REQUEST_BYTES) {
        throw new Error("Embedding input exceeds the request limit.");
      }
      const next = [...batch, input];
      if (next.length > BATCH_SIZE || Buffer.byteLength(requestBody(next)) > REQUEST_BYTES) {
        result.push(...await request(requestBody(batch), batch.length));
        batch = [input];
      } else {
        batch = next;
      }
    }
    if (batch.length) result.push(...await request(requestBody(batch), batch.length));
    return result;
  }

  return {
    embedSource: (texts) => embed(texts, documentPrefix),
    embedQuery: async (text) => (await embed([text], queryPrefix))[0],
  };
}
