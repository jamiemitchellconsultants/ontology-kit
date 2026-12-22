// Loads and validates ontology.config.json — the only per-repository file in the ontology kit.
// Both installed scripts read their repository-specific values through here, which is what lets
// check-ontology-terms.mjs and review-ontology-drift.mjs stay byte-identical across repositories.
//
// Validation is deliberately strict. A silently-ignored typo in this file is a silently weakened
// linter, so an unknown key is an error, and every allowlist entry must carry a written reason.
// The same reasoning is why `??` is never used to fall back on a present-but-`null` field: `null`
// is a value the author wrote, not an absent one, and coalescing it into a default would validate
// a config that looks configured while quietly disabling the check it configures.

import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

export const CONFIG_FILENAME = "ontology.config.json";
export const DEFAULT_RESPONSE_CAP = 4000;

const KNOWN_KEYS = new Set([
  "$schema",
  "ontologyPath",
  "namespaceUri",
  "sections",
  "allowlist",
  "bannedAliases",
  "ignorePaths",
  "semanticReview",
  "sourceGraph",
  "semanticIndex",
]);

const DEFAULT_NAMESPACE_URI = "https://ontology.example/ontology#";

const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;

const KNOWN_SECTION_KEYS = new Set(["required", "optional"]);

/**
 * @typedef {{ term: string, reason: string }} AllowlistEntry
 * @typedef {{ phrase: string, nameInstead: string[] }} BannedAlias
 * @typedef {{ ontologyPath: string, namespaceUri: string, sections: { required: string[], optional: string[] },
 *             allowlist: AllowlistEntry[], bannedAliases: BannedAlias[], ignorePaths: string[],
 *             semanticReview: { enabled: boolean, model: string, baseUrl: string, projection: "matched" | "full" },
 *             sourceGraph: { enabled: boolean, root: string, evidence: Record<string, string[]>,
 *                            markdownPath: string, repositoryUrl: string,
 *                            namingReview: { enabled: boolean, model: string, baseUrl: string } },
 *             semanticIndex: ReturnType<typeof validateSemanticIndex> }} OntologyConfig
 */

/**
 * Normalise a path the same way `ontologyPath` must be normalised (backslashes to forward
 * slashes, a leading "./" stripped), then reject it unless it is repository-relative with no
 * ".." segment. Shared by `validateConfig` (for `ontologyPath` read from `ontology.config.json`)
 * and the installer (for `--ontology-path`, before anything is written), so both enforce exactly
 * the same rule from one place rather than two copies drifting apart.
 *
 * Normalise before validating, not after: a Windows-authored "\docs\ontology.md" becomes
 * "/docs/ontology.md", so checking absoluteness first would pass a path that normalisation then
 * turns absolute.
 *
 * @param {string} rawPath
 * @param {string} label - what this path is called in the error message, e.g.
 *   `"ontology.config.json: ontologyPath"` or `"--ontology-path"`.
 * @returns {string}
 */
export function normaliseRepoRelativePath(rawPath, label) {
  const path = rawPath.trim().replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  if (isAbsolute(path) || path.startsWith("/") || WINDOWS_DRIVE_RE.test(path)) {
    throw new Error(`${label} must be repository-relative, not absolute: "${rawPath}"`);
  }
  if (path.split("/").includes("..")) {
    throw new Error(`${label} must not contain ".." segments: "${rawPath}"`);
  }
  return path;
}

function requireStringArray(value, label) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new Error(`${CONFIG_FILENAME}: ${label} must be an array of non-empty strings`);
  }
  return value.map((item) => item.trim());
}

function requireEntryArray(value, label) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error(`${CONFIG_FILENAME}: ${label} must be an array`);
  }
  return value;
}

function checkIndexObject(value, label, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${CONFIG_FILENAME}: ${label} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`${CONFIG_FILENAME}: unknown key "${label}.${key}"`);
  }
}

function indexSelectors(value, label) {
  return [...new Set(requireStringArray(value, label).map((path) => {
    const segments = path.replace(/\/$/, "").split("/");
    if (path.includes("\\") || path.includes("\0") || /^[A-Za-z]:/.test(path) ||
        segments.some((segment) => !segment || segment === "." || segment === "..")) {
      throw new Error(`${CONFIG_FILENAME}: ${label} requires repository-relative paths and directory prefixes`);
    }
    return path;
  }))].sort();
}

export function isLoopbackHost(hostname) {
  return hostname === "localhost" || hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

function validateIndexEmbedding(value) {
  const label = "semanticIndex.embedding";
  checkIndexObject(value, label, ["endpoint", "allowLanHttp", "model", "revision", "dimensions", "documentPrefix", "queryPrefix"]);
  const { endpoint, allowLanHttp = false, model, revision, dimensions, documentPrefix = "", queryPrefix = "" } = value;
  if (typeof allowLanHttp !== "boolean") throw new Error(`${CONFIG_FILENAME}: ${label}.allowLanHttp must be a boolean`);
  let url;
  try {
    if (typeof endpoint === "string" && !/[?#\s]/.test(endpoint)) url = new URL(endpoint);
  } catch {
    // Report a fixed diagnostic without echoing a URL that could contain credentials.
  }
  if (!url || url.username || url.password || url.pathname === "/" ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && (allowLanHttp || isLoopbackHost(url.hostname))))) {
    throw new Error(`${CONFIG_FILENAME}: ${label}.endpoint must be a credential-free HTTPS URL or loopback HTTP URL with a path; private LAN HTTP needs ${label}.allowLanHttp set to true`);
  }
  for (const [key, text] of [["model", model], ["revision", revision]]) {
    if (typeof text !== "string" || !text.trim()) throw new Error(`${CONFIG_FILENAME}: ${label}.${key} must be a non-empty string`);
  }
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 8192) {
    throw new Error(`${CONFIG_FILENAME}: ${label}.dimensions must be an integer from 1 to 8192`);
  }
  for (const [key, prefix] of [["documentPrefix", documentPrefix], ["queryPrefix", queryPrefix]]) {
    if (typeof prefix !== "string" || Buffer.byteLength(prefix) > 64 * 1024) {
      throw new Error(`${CONFIG_FILENAME}: ${label}.${key} must be a string within the embedding request limit`);
    }
  }
  return { endpoint: url.href, allowLanHttp, model: model.trim(), revision: revision.trim(), dimensions, documentPrefix, queryPrefix };
}

function validateIndexRelease(value) {
  if (value === undefined) return null;
  const label = "semanticIndex.release";
  checkIndexObject(value, label, ["repository", "publishers"]);
  const { repository, publishers } = value;
  if (typeof repository !== "string" || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*\/[a-z0-9][a-z0-9-]*\/(?!\.{1,2}$)[a-z0-9_.-]+$/i.test(repository)) {
    throw new Error(`${CONFIG_FILENAME}: ${label}.repository must be host/owner/repo`);
  }
  const logins = requireStringArray(publishers, `${label}.publishers`);
  if ((publishers !== undefined && !logins.length) || logins.some((login) => !/^[a-z0-9][a-z0-9_-]*$/i.test(login))) {
    throw new Error(`${CONFIG_FILENAME}: ${label}.publishers must list one or more GitHub logins`);
  }
  return { repository: repository.toLowerCase(), publishers: [...new Set(logins.map((login) => login.toLowerCase()))].sort() };
}

function validateSemanticIndex(value) {
  if (value === undefined) return null;
  const label = "semanticIndex";
  checkIndexObject(value, label, value?.enabled === false ? ["enabled"] : ["enabled", "scope", "embedding", "release", "responseCap"]);
  if (typeof value.enabled !== "boolean") throw new Error(`${CONFIG_FILENAME}: ${label}.enabled must be a boolean`);
  if (!value.enabled) return { enabled: false };
  checkIndexObject(value.scope, `${label}.scope`, ["include", "exclude"]);
  const include = indexSelectors(value.scope.include, `${label}.scope.include`);
  if (!include.length) throw new Error(`${CONFIG_FILENAME}: ${label}.scope.include must name at least one path or directory prefix`);
  const exclude = indexSelectors(value.scope.exclude, `${label}.scope.exclude`);
  if (value.responseCap !== undefined && (!Number.isSafeInteger(value.responseCap) || value.responseCap < 1)) {
    throw new Error(`${CONFIG_FILENAME}: ${label}.responseCap must be a positive integer of estimated tokens`);
  }
  return {
    enabled: true, scope: { include, exclude }, embedding: validateIndexEmbedding(value.embedding), release: validateIndexRelease(value.release),
    responseCap: value.responseCap ?? DEFAULT_RESPONSE_CAP,
  };
}

// allowProjection: only semanticReview has a projection setting (ADR 0028); namingReview does not.
function validateModelReview(value, label, { allowProjection = false } = {}) {
  const withProjection = (result, projection = "matched") => (allowProjection ? { ...result, projection } : result);
  if (value === undefined) return withProjection({ enabled: false, model: "", baseUrl: "" });
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${CONFIG_FILENAME}: ${label} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!["enabled", "model", "baseUrl", ...(allowProjection ? ["projection"] : [])].includes(key)) {
      throw new Error(`${CONFIG_FILENAME}: unknown key "${label}.${key}"`);
    }
  }
  if (typeof value.enabled !== "boolean") {
    throw new Error(`${CONFIG_FILENAME}: ${label}.enabled must be a boolean`);
  }
  // Compared with undefined, not ??, so an explicit null is rejected rather than defaulted.
  const projection = value.projection === undefined ? "matched" : value.projection;
  if (allowProjection && !["matched", "full"].includes(projection)) {
    throw new Error(`${CONFIG_FILENAME}: ${label}.projection must be "matched" or "full", got ${JSON.stringify(value.projection)}`);
  }
  const model = value.model === undefined ? "" : value.model;
  const baseUrl = value.baseUrl === undefined ? "" : value.baseUrl;
  if (typeof model !== "string" || (value.enabled && !model.trim())) {
    throw new Error(`${CONFIG_FILENAME}: ${label}.model must be a non-empty string when enabled`);
  }
  if (typeof baseUrl !== "string" || (value.enabled && !baseUrl.trim())) {
    throw new Error(`${CONFIG_FILENAME}: ${label}.baseUrl must be a non-empty URL when enabled`);
  }
  if (baseUrl.trim()) {
    let parsed;
    try {
      parsed = new URL(baseUrl.trim());
    } catch {
      throw new Error(`${CONFIG_FILENAME}: ${label}.baseUrl must be a valid HTTP(S) URL`);
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new Error(`${CONFIG_FILENAME}: ${label}.baseUrl must use HTTP(S)`);
    }
    if (parsed.username || parsed.password) {
      throw new Error(`${CONFIG_FILENAME}: ${label}.baseUrl must not contain a credential`);
    }
  }
  return withProjection({ enabled: value.enabled, model: model.trim(), baseUrl: baseUrl.trim().replace(/\/+$/, "") }, projection);
}

function validateSourceGraph(value, ontologyPath) {
  const defaultRoot = "docs/source-knowledge-graph";
  if (value === undefined) value = { enabled: false };
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${CONFIG_FILENAME}: sourceGraph must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!["enabled", "root", "evidence", "markdownPath", "repositoryUrl", "namingReview"].includes(key)) {
      throw new Error(`${CONFIG_FILENAME}: unknown key "sourceGraph.${key}"`);
    }
  }
  if (typeof value.enabled !== "boolean") {
    throw new Error(`${CONFIG_FILENAME}: sourceGraph.enabled must be a boolean`);
  }
  const root = value.root === undefined ? defaultRoot : value.root;
  if (typeof root !== "string" || !root.trim()) {
    throw new Error(`${CONFIG_FILENAME}: sourceGraph.root must be a non-empty string`);
  }
  const normalizedRoot = normaliseRepoRelativePath(root, `${CONFIG_FILENAME}: sourceGraph.root`);
  if (!normalizedRoot) throw new Error(`${CONFIG_FILENAME}: sourceGraph.root must be non-empty`);
  const inputEvidence = value.evidence === undefined ? {} : value.evidence;
  if (inputEvidence === null || typeof inputEvidence !== "object" || Array.isArray(inputEvidence)) {
    throw new Error(`${CONFIG_FILENAME}: sourceGraph.evidence must be an object`);
  }
  const evidence = {};
  for (const [role, selectors] of Object.entries(inputEvidence)) {
    const label = `sourceGraph.evidence.${role}`;
    if (!["implementation", "test", "selected-document", "ontology", "deployment"].includes(role)) {
      throw new Error(`${CONFIG_FILENAME}: unknown key "${label}"`);
    }
    if (!Array.isArray(selectors)) throw new Error(`${CONFIG_FILENAME}: ${label} must be an array`);
    evidence[role] = requireStringArray(selectors, label).map((selector) => {
      const normalized = normaliseRepoRelativePath(selector, `${CONFIG_FILENAME}: ${label}`);
      if (!normalized) throw new Error(`${CONFIG_FILENAME}: ${label} must contain non-empty selectors`);
      return normalized;
    });
  }
  if (value.enabled && !ontologyPath.endsWith(".md")) {
    throw new Error(`${CONFIG_FILENAME}: sourceGraph requires ontologyPath ending in .md`);
  }
  const outputLabel = `${CONFIG_FILENAME}: sourceGraph.markdownPath`;
  const output = value.markdownPath === undefined ? `${normalizedRoot}/README.md` : value.markdownPath;
  if (typeof output !== "string" || !output.trim()) throw new Error(`${outputLabel} must be a non-empty path`);
  const markdownPath = normaliseRepoRelativePath(output, outputLabel);
  if (!markdownPath.startsWith(normalizedRoot + "/") || !markdownPath.endsWith(".md") ||
      markdownPath.split("/").some((part) => !part || part === ".") ||
      [ontologyPath, ontologyPath.replace(/\.md$/, ".ttl")].includes(markdownPath)) {
    throw new Error(`${outputLabel} must be a distinct .md file strictly inside the graph root`);
  }
  const repositoryUrl = validateRepositoryUrl(value.repositoryUrl);
  const namingReview = validateModelReview(value.namingReview, "sourceGraph.namingReview");
  if (namingReview.enabled && !value.enabled) {
    throw new Error(`${CONFIG_FILENAME}: sourceGraph.namingReview requires sourceGraph.enabled`);
  }
  return { enabled: value.enabled, root: normalizedRoot, evidence, markdownPath, repositoryUrl, namingReview };
}

function validateRepositoryUrl(value) {
  const label = `${CONFIG_FILENAME}: sourceGraph.repositoryUrl`;
  if (value === undefined) return "";
  if (typeof value !== "string") throw new Error(`${label} must be an HTTPS repository browser URL`);
  const raw = value.trim();
  if (!raw) return "";
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error(`${label} must be an HTTPS repository browser URL`); }
  const rawPath = /^https:\/\/[^/]+(\/[^?#]*)?$/i.exec(raw)?.[1]?.replace(/\/$/, "");
  let segments;
  try { segments = rawPath?.slice(1).split("/").map(decodeURIComponent); } catch { /* rejected below */ }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || raw.includes("?") || raw.includes("#") ||
      segments?.length !== 2 || segments.some((part) => !/^[A-Za-z0-9_.-]+$/.test(part) || part === "." || part === "..")) {
    throw new Error(`${label} must be HTTPS with an owner/repository path and no credentials, query or fragment`);
  }
  return `${parsed.origin}/${segments.join("/")}`;
}

/**
 * @param {unknown} raw
 * @param {{ ontologyExists?: (path: string) => boolean }} [deps]
 * @returns {OntologyConfig}
 */
export function validateConfig(raw, deps = {}) {
  const ontologyExists = deps.ontologyExists ?? existsSync;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${CONFIG_FILENAME}: expected a JSON object`);
  }
  const input = /** @type {Record<string, any>} */ (raw);

  for (const key of Object.keys(input)) {
    if (!KNOWN_KEYS.has(key)) {
      throw new Error(
        `${CONFIG_FILENAME}: unknown key "${key}" — expected one of ${[...KNOWN_KEYS].join(", ")}`,
      );
    }
  }

  if (typeof input.ontologyPath !== "string" || !input.ontologyPath.trim()) {
    throw new Error(`${CONFIG_FILENAME}: ontologyPath is required and must be a non-empty string`);
  }
  // The linter's `file !== ontologyPath` self-exclusion depends on this normalisation happening
  // before the absolute/".." checks below — see normaliseRepoRelativePath's own comment.
  const ontologyPath = normaliseRepoRelativePath(input.ontologyPath, `${CONFIG_FILENAME}: ontologyPath`);
  if (!ontologyExists(ontologyPath)) {
    throw new Error(
      `${CONFIG_FILENAME}: ontologyPath "${ontologyPath}" does not exist — ` +
        `create the ontology file or correct the path`,
    );
  }

  const sections = input.sections === undefined ? {} : input.sections;
  if (sections === null || typeof sections !== "object" || Array.isArray(sections)) {
    throw new Error(`${CONFIG_FILENAME}: sections must be an object`);
  }
  // A typo here (e.g. "optionl" for "optional") would otherwise be silently ignored the same way
  // an unknown top-level key would be — except its effect is worse: `sections.required` and
  // `sections.optional` would both quietly resolve to `[]`, projectOntology would then reject the
  // resulting empty section list (see review-ontology-drift.mjs), but only at the point something
  // actually calls it — a core install that never reads `sections` would never notice at all. Catch
  // the typo here, at the same place every other unknown key is caught.
  for (const key of Object.keys(sections)) {
    if (!KNOWN_SECTION_KEYS.has(key)) {
      throw new Error(
        `${CONFIG_FILENAME}: unknown key "sections.${key}" — expected one of ${[...KNOWN_SECTION_KEYS].join(", ")}`,
      );
    }
  }

  const allowlist = requireEntryArray(input.allowlist, "allowlist").map((entry, index) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`${CONFIG_FILENAME}: allowlist entry ${index} must be an object`);
    }
    if (typeof entry.term !== "string" || !entry.term.trim()) {
      throw new Error(`${CONFIG_FILENAME}: allowlist entry ${index} has no term`);
    }
    const term = entry.term.trim();
    if (typeof entry.reason !== "string" || !entry.reason.trim()) {
      throw new Error(
        `${CONFIG_FILENAME}: allowlist entry "${term}" has no reason — ` +
          `every allowlisted term must say why it is not a domain concept`,
      );
    }
    return { term, reason: entry.reason.trim() };
  });

  const bannedAliases = requireEntryArray(input.bannedAliases, "bannedAliases").map((entry, index) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`${CONFIG_FILENAME}: bannedAliases entry ${index} must be an object`);
    }
    if (typeof entry.phrase !== "string" || !entry.phrase.trim()) {
      throw new Error(`${CONFIG_FILENAME}: bannedAliases entry ${index} has no phrase`);
    }
    const phrase = entry.phrase.trim();
    return {
      phrase,
      nameInstead: requireStringArray(entry.nameInstead, `bannedAliases["${phrase}"].nameInstead`),
    };
  });

  let namespaceUri = DEFAULT_NAMESPACE_URI;
  if (input.namespaceUri !== undefined) {
    if (typeof input.namespaceUri !== "string" || !input.namespaceUri.trim()) {
      throw new Error(`${CONFIG_FILENAME}: namespaceUri must be a non-empty string`);
    }
    namespaceUri = input.namespaceUri.trim();
  }

  return {
    ontologyPath,
    namespaceUri,
    sections: {
      required: requireStringArray(sections.required, "sections.required"),
      optional: requireStringArray(sections.optional, "sections.optional"),
    },
    allowlist,
    bannedAliases,
    ignorePaths: requireStringArray(input.ignorePaths, "ignorePaths"),
    semanticReview: validateModelReview(input.semanticReview, "semanticReview", { allowProjection: true }),
    sourceGraph: validateSourceGraph(input.sourceGraph, ontologyPath),
    semanticIndex: validateSemanticIndex(input.semanticIndex),
  };
}

/**
 * @param {{ cwd?: string, configPath?: string }} [options]
 * @returns {OntologyConfig}
 */
export function loadConfig(options = {}) {
  const configPath = options.configPath ?? join(options.cwd ?? process.cwd(), CONFIG_FILENAME);
  // The ontology path is repo-relative, so it must resolve against the repository root. `cwd`
  // is that root when given; otherwise fall back to the directory the config itself lives in
  // (not process.cwd()) so that pointing configPath at a config elsewhere on disk still resolves
  // ontologyPath next to it, rather than against whatever directory this process happens to run from.
  const baseDir = options.cwd ?? (options.configPath ? dirname(options.configPath) : process.cwd());
  if (!existsSync(configPath)) {
    throw new Error(
      `${CONFIG_FILENAME} not found at ${configPath} — run the ontology kit installer, ` +
        `or run this script from the repository root`,
    );
  }
  const text = readFileSync(configPath, "utf8").replace(/^\uFEFF/, "");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `${configPath} is not valid JSON: ${error instanceof Error ? error.message : error}`,
    );
  }
  return validateConfig(parsed, {
    ontologyExists: (path) => existsSync(isAbsolute(path) ? path : join(baseDir, path)),
  });
}
