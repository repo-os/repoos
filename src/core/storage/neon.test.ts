/**
 * Neon Object Storage provider tests (#0660).
 *
 * The provider is exercised through an injected fake transport, so the full
 * request path (key mapping, signed headers, S3 verb + query, response
 * handling) is asserted without any network access. The credential model and
 * the registry integration (`status()` drives the #0659 local fallback) are
 * covered here too. SigV4 correctness is proven separately against the AWS
 * vectors in `sigv4.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NEON_MAX_OBJECT_BYTES,
  baseDiscriminator,
  neonObjectKey,
  neonStorageProvider,
  parseListKeys,
} from "./neon.js";
import {
  NEON_ACCESS_KEY_ID_ENV,
  NEON_BUCKET_ENV,
  NEON_ENDPOINT_ENV,
  NEON_PREFIX_ENV,
  NEON_REGION_ENV,
  NEON_REPOSITORY_ID_ENV,
  NEON_SECRET_ACCESS_KEY_ENV,
  isNeonCredential,
  readNeonCredentials,
} from "./neon-credentials.js";
import { presignGet } from "./sigv4.js";
import {
  describeStorage,
  getStorageProviderFactory,
  listStorageProviderIds,
  resolveStorageProvider,
} from "./registry.js";
import type { SyncHttpRequest, SyncHttpResponse } from "./sync-http.js";
import type { NeonStorageCredentials } from "./neon-credentials.js";

const CRED: NeonStorageCredentials = {
  endpoint: "https://br-example.storage-c-2.us-east-2.aws.neon.tech",
  region: "us-east-2",
  bucket: "repoos-attachments",
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
  prefix: "",
  repositoryId: "repo-example",
};

const BASE = "/repo/work";

function gitCheckout(root: string, remote: string): string {
  mkdirSync(join(root, "work"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["remote", "add", "origin", remote], { cwd: root });
  return join(root, "work");
}

/** A single recorded request/response pair from the fake transport. */
interface Call {
  request: SyncHttpRequest;
  response: SyncHttpResponse;
}

/**
 * A fake transport that records every request and replies from a queue of
 * handlers; the last handler is reused when the queue is exhausted.
 */
function fakeTransport(handlers: Array<(req: SyncHttpRequest) => Partial<SyncHttpResponse>>): {
  calls: Call[];
  transport: (req: SyncHttpRequest) => SyncHttpResponse;
} {
  const calls: Call[] = [];
  return {
    calls,
    transport(request) {
      const handler = handlers[Math.min(calls.length, handlers.length - 1)];
      const response: SyncHttpResponse = {
        status: 200,
        statusText: "OK",
        headers: {},
        body: Buffer.alloc(0),
        ...handler(request),
      };
      calls.push({ request, response });
      return response;
    },
  };
}

function build(handlers: Array<(req: SyncHttpRequest) => Partial<SyncHttpResponse>>) {
  const { calls, transport } = fakeTransport(handlers);
  const provider = neonStorageProvider(BASE, { credentials: CRED, transport });
  return { provider, calls };
}

describe("Neon credential model (#0660)", () => {
  const complete = {
    [NEON_ENDPOINT_ENV]: "https://br-x.neon.tech",
    [NEON_REGION_ENV]: "us-east-2",
    [NEON_BUCKET_ENV]: "bucket",
    [NEON_ACCESS_KEY_ID_ENV]: "key",
    [NEON_SECRET_ACCESS_KEY_ENV]: "secret",
    [NEON_REPOSITORY_ID_ENV]: "repo-example",
  };

  it("reads a complete credential from the environment", () => {
    const cred = readNeonCredentials(complete);
    expect(isNeonCredential(cred)).toBe(true);
    if (isNeonCredential(cred)) {
      expect(cred.endpoint).toBe("https://br-x.neon.tech");
      expect(cred.region).toBe("us-east-2");
      expect(cred.bucket).toBe("bucket");
      expect(cred.prefix).toBe("");
      expect(cred.repositoryId).toBe("repo-example");
    }
  });

  it("normalizes a trailing slash off the endpoint and slashes off the prefix", () => {
    const cred = readNeonCredentials({
      ...complete,
      [NEON_ENDPOINT_ENV]: "https://br-x.neon.tech/",
      [NEON_PREFIX_ENV]: "/instances/abc/",
    });
    expect(isNeonCredential(cred)).toBe(true);
    if (isNeonCredential(cred)) {
      expect(cred.endpoint).toBe("https://br-x.neon.tech");
      expect(cred.prefix).toBe("instances/abc");
    }
  });

  it("reports exactly which env vars are missing, without leaking values", () => {
    const cred = readNeonCredentials({ [NEON_REGION_ENV]: "us-east-2" });
    expect(isNeonCredential(cred)).toBe(false);
    if (!isNeonCredential(cred)) {
      expect(cred.problem).toContain(NEON_ENDPOINT_ENV);
      expect(cred.problem).toContain(NEON_BUCKET_ENV);
      expect(cred.problem).toContain(NEON_ACCESS_KEY_ID_ENV);
      expect(cred.problem).toContain(NEON_SECRET_ACCESS_KEY_ENV);
      expect(cred.problem).toContain("local storage");
    }
  });

  it("rejects a non-https or unparseable endpoint", () => {
    const http = readNeonCredentials({ ...complete, [NEON_ENDPOINT_ENV]: "http://br-x.neon.tech" });
    expect(isNeonCredential(http)).toBe(false);
    if (!isNeonCredential(http)) expect(http.problem).toMatch(/https/);

    const bad = readNeonCredentials({ ...complete, [NEON_ENDPOINT_ENV]: "not a url" });
    expect(isNeonCredential(bad)).toBe(false);
  });
});

describe("Neon object-key mapping", () => {
  it("maps namespace/name under the prefix and base discriminator", () => {
    const key = neonObjectKey(
      { prefix: "", repositoryId: CRED.repositoryId },
      BASE,
      "0123",
      "screenshot-1.png",
    );
    expect(key).toBe(`${baseDiscriminator(BASE, CRED.repositoryId)}/0123/screenshot-1.png`);
  });

  it("uses the same object keys for clones and worktrees of one remote repository", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-neon-identity-"));
    try {
      const remote = "https://github.com/example/project.git";
      const mainBase = gitCheckout(join(root, "machine-a", "project"), remote);
      const movedBase = gitCheckout(join(root, "machine-b", "project"), remote);
      const worktreeBase = gitCheckout(join(root, "task-worktree"), remote);
      const key = (base: string) =>
        neonObjectKey({ prefix: "instance", repositoryId: "repo-example" }, base, "0123", "a.png");
      expect(key(mainBase)).toBe(key(movedBase));
      expect(key(mainBase)).toBe(key(worktreeBase));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("isolates forks with identical remotes by stable repository ids", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-neon-fork-identity-"));
    try {
      const origin = "https://github.com/upstream/project.git";
      const forkA = gitCheckout(join(root, "fork-a", "project"), origin);
      const forkB = gitCheckout(join(root, "fork-b", "project"), origin);
      expect(baseDiscriminator(forkA, "repo-alice")).not.toBe(baseDiscriminator(forkB, "repo-bob"));
      const clone = gitCheckout(join(root, "clone", "project"), origin);
      expect(baseDiscriminator(forkA, "repo-alice")).toBe(baseDiscriminator(clone, "repo-alice"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("puts a configured prefix first and keeps repositories and bases apart", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-neon-isolation-"));
    try {
      const workBase = gitCheckout(join(root, "project"), "https://github.com/example/project.git");
      const otherRepoBase = gitCheckout(
        join(root, "other"),
        "https://github.com/example/other.git",
      );
      const inputsBase = join(root, "project", "inputs");
      mkdirSync(inputsBase, { recursive: true });
      const work = neonObjectKey(
        { prefix: "inst1", repositoryId: "repo-a" },
        workBase,
        "0123",
        "a.png",
      );
      const inputs = neonObjectKey(
        { prefix: "inst1", repositoryId: "repo-a" },
        inputsBase,
        "0123",
        "a.png",
      );
      const otherRepo = neonObjectKey(
        { prefix: "inst1", repositoryId: "repo-b" },
        otherRepoBase,
        "0123",
        "a.png",
      );
      expect(work).toBe(`inst1/${baseDiscriminator(workBase, "repo-a")}/0123/a.png`);
      expect(inputs).not.toBe(work);
      expect(otherRepo).not.toBe(work);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("isolates identical object references across repositories and instances", () => {
    const repoA = neonObjectKey(
      { prefix: "instance-a", repositoryId: "repo-a" },
      "/x/work",
      "0123",
      "att.png",
    );
    const repoB = neonObjectKey(
      { prefix: "instance-a", repositoryId: "repo-b" },
      "/x/work",
      "0123",
      "att.png",
    );
    const otherInstance = neonObjectKey(
      { prefix: "instance-b", repositoryId: "repo-a" },
      "/x/work",
      "0123",
      "att.png",
    );
    const sameRepoOtherClone = neonObjectKey(
      { prefix: "instance-a", repositoryId: "repo-a" },
      "/y/work",
      "0123",
      "att.png",
    );
    expect(repoA).not.toBe(repoB);
    expect(repoA).not.toBe(otherInstance);
    // The same repository ID keeps the same key from another clone or worktree.
    expect(repoA).toBe(sameRepoOtherClone);
  });

  it("keeps instances apart by repository ID even with the default empty prefix", () => {
    const a = neonObjectKey(
      { prefix: "", repositoryId: "instance-one" },
      "/x/work",
      "0123",
      "att.png",
    );
    const b = neonObjectKey(
      { prefix: "", repositoryId: "instance-two" },
      "/x/work",
      "0123",
      "att.png",
    );
    expect(a).not.toBeNull();
    expect(a).not.toBe(b);
  });

  it("denies serving a stored object through another repository or instance", () => {
    const objects = new Map<string, Buffer>();
    const transport = (request: SyncHttpRequest): SyncHttpResponse => {
      const path = new URL(request.url).pathname;
      if (request.method === "PUT") {
        objects.set(path, request.body ?? Buffer.alloc(0));
        return { status: 200, statusText: "OK", headers: {}, body: Buffer.alloc(0) };
      }
      const data = objects.get(path);
      return data
        ? { status: 200, statusText: "OK", headers: {}, body: data }
        : { status: 404, statusText: "Not Found", headers: {}, body: Buffer.alloc(0) };
    };
    const writer = neonStorageProvider("/repo-a/work", { credentials: CRED, transport });
    const otherRepo = neonStorageProvider("/repo-b/work", {
      credentials: { ...CRED, repositoryId: "another-repository" },
      transport,
    });
    const otherInstance = neonStorageProvider("/repo-a/work", {
      credentials: { ...CRED, prefix: "instance-b" },
      transport,
    });

    expect(writer.put("0123", "att.png", Buffer.from("private bytes"))).toEqual({});
    expect(writer.get("0123", "att.png")?.toString()).toBe("private bytes");
    expect(otherRepo.get("0123", "att.png")).toBeNull();
    expect(otherInstance.get("0123", "att.png")).toBeNull();
  });

  it("refuses unsafe names and namespaces", () => {
    expect(
      neonObjectKey({ prefix: "", repositoryId: CRED.repositoryId }, BASE, "..", "a.png"),
    ).toBeNull();
    expect(
      neonObjectKey({ prefix: "", repositoryId: CRED.repositoryId }, BASE, "0123", "../a.png"),
    ).toBeNull();
    expect(
      neonObjectKey({ prefix: "", repositoryId: CRED.repositoryId }, BASE, "0123", "a\\b"),
    ).toBeNull();
  });

  it("parses ListObjectsV2 keys, decoding XML entities", () => {
    const xml =
      "<ListBucketResult><IsTruncated>false</IsTruncated>" +
      "<Contents><Key>p/0123/a.png</Key></Contents>" +
      "<Contents><Key>p/0123/b&amp;c.png</Key></Contents></ListBucketResult>";
    expect(parseListKeys(xml)).toEqual(["p/0123/a.png", "p/0123/b&c.png"]);
  });
});

describe("Neon provider implements the StorageProvider contract", () => {
  it("issues signed read URLs that expire within the tested lifetime", () => {
    const issued = new Date("2026-12-13T00:00:00.000Z");
    const signedProvider = neonStorageProvider(BASE, {
      credentials: CRED,
      transport: (request) => {
        const handler = request.method === "HEAD" ? 200 : 403;
        return {
          status: handler,
          statusText: handler === 200 ? "OK" : "Forbidden",
          headers: {},
          body: Buffer.alloc(0),
        };
      },
      now: () => issued,
    });
    const url = new URL(signedProvider.temporaryUrl!("0123", "att.png", 300)!);
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    const expiresAt =
      Date.parse(
        url.searchParams
          .get("X-Amz-Date")!
          .replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z"),
      ) +
      Number(url.searchParams.get("X-Amz-Expires")) * 1000;
    expect(expiresAt).toBe(issued.getTime() + 300_000);
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[a-f0-9]{64}$/);
    expect(signedProvider.temporaryUrl!("0123", "att.png", 601)).toBeNull();

    const replay = (at: Date): number => {
      const signature = url.searchParams.get("X-Amz-Signature");
      const issuedAt = url.searchParams
        .get("X-Amz-Date")!
        .replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z");
      const expiresAt = Date.parse(issuedAt) + Number(url.searchParams.get("X-Amz-Expires")) * 1000;
      if (!signature || at.getTime() >= expiresAt) return 403;

      const unsigned = new URL(url);
      unsigned.searchParams.delete("X-Amz-Signature");
      const expected = new URL(
        presignGet(
          unsigned.toString(),
          { accessKeyId: CRED.accessKeyId, secretAccessKey: CRED.secretAccessKey },
          CRED.region,
          Number(url.searchParams.get("X-Amz-Expires")),
          new Date(issuedAt),
        ),
      );
      return expected.searchParams.get("X-Amz-Signature") === signature ? 200 : 403;
    };
    expect(replay(new Date(issued.getTime() + 299_999))).toBe(200);
    expect(replay(new Date(issued.getTime() + 300_000))).toBe(403);
  });

  it("refuses to issue a URL when an existing object is anonymously readable", () => {
    const provider = neonStorageProvider(BASE, {
      credentials: CRED,
      transport: (request) => ({
        status: request.method === "HEAD" ? 200 : 200,
        statusText: "OK",
        headers: {},
        body: Buffer.from("public bytes"),
      }),
    });
    expect(provider.temporaryUrl!("0123", "att.png")).toBeNull();
  });

  it("refuses to issue a URL when the bucket can be anonymously listed", () => {
    const provider = neonStorageProvider(BASE, {
      credentials: CRED,
      transport: (request) => {
        const publiclyListable = new URL(request.url).searchParams.has("list-type");
        const status = request.method === "HEAD" ? 200 : publiclyListable ? 200 : 403;
        return {
          status,
          statusText: status === 200 ? "OK" : "Forbidden",
          headers: {},
          body: Buffer.alloc(0),
        };
      },
    });
    expect(provider.temporaryUrl!("0123", "att.png")).toBeNull();
  });

  it("reports available with complete credentials, unavailable without", () => {
    const ok = neonStorageProvider(BASE, { credentials: CRED, transport: () => ({}) as never });
    expect(ok.status?.()).toEqual({ available: true });

    const none = neonStorageProvider(BASE, {
      credentials: { problem: "Neon Object Storage isn't configured yet." },
      transport: () => ({}) as never,
    });
    expect(none.status?.()).toMatchObject({ available: false });
  });

  it("PUT stores bytes at the mapped key with a signed request", () => {
    const { provider, calls } = build([() => ({ status: 200 })]);
    const result = provider.put("0123", "screenshot-1.png", Buffer.from("PNGDATA"));
    expect(result).toEqual({});
    expect(calls).toHaveLength(1);
    const { request } = calls[0];
    expect(request.method).toBe("PUT");
    expect(request.url).toBe(
      `${CRED.endpoint}/${CRED.bucket}/${baseDiscriminator(BASE, CRED.repositoryId)}/0123/screenshot-1.png`,
    );
    expect(request.headers["authorization"]).toContain("AWS4-HMAC-SHA256");
    expect(request.headers["content-type"]).toBe("application/octet-stream");
    expect(request.body?.toString()).toBe("PNGDATA");
  });

  it("PUT returns an error the caller can surface, never throws", () => {
    const { provider } = build([() => ({ status: 500, statusText: "Server Error" })]);
    const result = provider.put("0123", "a.png", Buffer.from("x"));
    expect(result).toMatchObject({ error: expect.stringContaining("HTTP 500") });
  });

  it("PUT refuses an object over the verified 5 GiB Neon ceiling", () => {
    const { provider, calls } = build([() => ({ status: 200 })]);
    // A Buffer header at the limit without allocating 5 GiB.
    const big = Buffer.alloc(1);
    Object.defineProperty(big, "length", { value: NEON_MAX_OBJECT_BYTES + 1 });
    const result = provider.put("0123", "huge.bin", big);
    expect(result).toMatchObject({ error: expect.stringContaining("5 GiB") });
    expect(calls).toHaveLength(0);
  });

  it("GET returns bytes on 200 and null on 404 (never throws)", () => {
    const ok = build([() => ({ status: 200, body: Buffer.from("BYTES") })]);
    expect(ok.provider.get("0123", "a.png")?.toString()).toBe("BYTES");

    const miss = build([() => ({ status: 404 })]);
    expect(miss.provider.get("0123", "a.png")).toBeNull();

    const boom = build([
      () => {
        throw new Error("network down");
      },
    ]);
    expect(boom.provider.get("0123", "a.png")).toBeNull();
  });

  it("reads legacy path-keyed objects before falling back to a miss", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-neon-legacy-"));
    try {
      mkdirSync(join(root, "work"), { recursive: true });
      execFileSync("git", ["init", "-q"], { cwd: root });
      execFileSync("git", ["remote", "add", "origin", "https://github.com/example/project.git"], {
        cwd: root,
      });
      const base = join(root, "work");
      const legacy = createHash("sha256").update(base).digest("hex").slice(0, 16);
      const stable = baseDiscriminator(base, CRED.repositoryId);
      const { provider, calls } = (() => {
        const { calls, transport } = fakeTransport([
          () => ({ status: 404 }),
          () => ({ status: 404 }),
          () => ({ status: 200, body: Buffer.from("legacy bytes") }),
        ]);
        return {
          provider: neonStorageProvider(base, { credentials: CRED, transport }),
          calls,
        };
      })();
      expect(stable).not.toBe(legacy);
      expect(provider.get("0123", "a.png")?.toString()).toBe("legacy bytes");
      const remoteLegacy = createHash("sha256")
        .update("remotes:origin\thttps://github.com/example/project.git\0work")
        .digest("hex")
        .slice(0, 16);
      expect(calls.map(({ request }) => request.url)).toEqual([
        `${CRED.endpoint}/${CRED.bucket}/${stable}/0123/a.png`,
        `${CRED.endpoint}/${CRED.bucket}/${remoteLegacy}/0123/a.png`,
        `${CRED.endpoint}/${CRED.bucket}/${legacy}/0123/a.png`,
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads objects written under the prior remote-set discriminator", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-neon-remote-legacy-"));
    try {
      const base = gitCheckout(join(root, "project"), "https://github.com/example/project.git");
      const legacy = createHash("sha256")
        .update("remotes:origin\thttps://github.com/example/project.git\0work")
        .digest("hex")
        .slice(0, 16);
      const { provider, calls } = (() => {
        const { calls, transport } = fakeTransport([
          () => ({ status: 404 }),
          () => ({ status: 200, body: Buffer.from("remote legacy bytes") }),
        ]);
        return { provider: neonStorageProvider(base, { credentials: CRED, transport }), calls };
      })();
      expect(provider.get("0123", "a.png")?.toString()).toBe("remote legacy bytes");
      expect(calls.map(({ request }) => request.url)).toEqual([
        `${CRED.endpoint}/${CRED.bucket}/${baseDiscriminator(base, CRED.repositoryId)}/0123/a.png`,
        `${CRED.endpoint}/${CRED.bucket}/${legacy}/0123/a.png`,
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("promotes a legacy object only after a definite stable-key miss", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-neon-promote-"));
    try {
      const base = gitCheckout(root, "https://example.test/repo.git");
      const { calls, transport } = fakeTransport([
        () => ({ status: 404 }),
        () => ({ status: 200, body: Buffer.from("old") }),
        () => ({ status: 200 }),
      ]);
      const provider = neonStorageProvider(base, { credentials: CRED, transport });
      expect(provider.promoteLegacy("0123", "a.png")).toBe("promoted");
      expect(calls.map((call) => call.request.method)).toEqual(["GET", "GET", "PUT"]);
      expect(calls[2]!.request.body?.toString()).toBe("old");
      const failed = fakeTransport([() => ({ status: 503 })]);
      expect(
        neonStorageProvider(base, { credentials: CRED, transport: failed.transport }).promoteLegacy(
          "0123",
          "a.png",
        ),
      ).toBe("error");
      expect(failed.calls).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("get/list return null/[] and never throw when unconfigured", () => {
    const provider = neonStorageProvider(BASE, {
      credentials: { problem: "not configured" },
      transport: () => ({}) as never,
    });
    expect(provider.get("0123", "a.png")).toBeNull();
    expect(provider.list("0123")).toEqual([]);
    expect(provider.remove("0123", "a.png")).toBe(false);
    expect(provider.put("0123", "a.png", Buffer.from("x"))).toMatchObject({
      error: "not configured",
    });
  });

  it("LIST pages ListObjectsV2 and strips the namespace prefix", () => {
    const prefix = `${baseDiscriminator(BASE, CRED.repositoryId)}/0123`;
    const page1 =
      "<ListBucketResult><IsTruncated>true</IsTruncated>" +
      `<Contents><Key>${prefix}/a.png</Key></Contents>` +
      "<NextContinuationToken>TOK</NextContinuationToken></ListBucketResult>";
    const page2 =
      "<ListBucketResult><IsTruncated>false</IsTruncated>" +
      `<Contents><Key>${prefix}/b.png</Key></Contents></ListBucketResult>`;
    const { provider, calls } = build([
      () => ({ status: 200, body: Buffer.from(page1) }),
      () => ({ status: 200, body: Buffer.from(page2) }),
      // The path-derived legacy prefix is listed too and has no objects here.
      () => ({
        status: 200,
        body: Buffer.from("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>"),
      }),
    ]);
    expect(provider.list("0123").sort()).toEqual(["a.png", "b.png"]);
    expect(calls).toHaveLength(3);
    expect(calls[0].request.url).toContain(`/${CRED.bucket}?`);
    expect(calls[0].request.url).not.toContain(`${CRED.bucket}/${CRED.bucket}`);
    expect(calls[0].request.url).toContain("list-type=2");
    expect(calls[0].request.url).toContain(`prefix=${encodeURIComponent(`${prefix}/`)}`);
    expect(calls[1].request.url).toContain("continuation-token=TOK");
  });

  it("lists namespaces for the explicit orphan sweep", () => {
    const root = `${baseDiscriminator(BASE, CRED.repositoryId)}/`;
    const xml = `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>${root}orphan/a.png</Key></Contents><Contents><Key>${root}live/b.png</Key></Contents></ListBucketResult>`;
    const { provider } = build([() => ({ status: 200, body: Buffer.from(xml) })]);
    expect(provider.listNamespaces?.()).toEqual(["live", "orphan"]);
  });

  it("REMOVE reports failure when the current-key delete fails, even if a legacy delete answers 204", () => {
    const { provider, calls } = build([() => ({ status: 500 }), () => ({ status: 204 })]);
    expect(provider.remove("0123", "a.png")).toBe(false);
    expect(calls.map(({ request }) => request.method)).toEqual(["DELETE", "DELETE"]);
  });

  it("REMOVE deletes one object and reports success on 204", () => {
    const { provider, calls } = build([() => ({ status: 204 })]);
    expect(provider.remove("0123", "a.png")).toBe(true);
    expect(calls[0].request.method).toBe("DELETE");
  });

  it("removeNamespace lists then batch-deletes, chunking at 1,000 keys", () => {
    const prefix = `${baseDiscriminator(BASE, CRED.repositoryId)}/0123`;
    const keys = Array.from(
      { length: 1500 },
      (_, i) => `<Contents><Key>${prefix}/f${i}.png</Key></Contents>`,
    ).join("");
    const listXml = `<ListBucketResult><IsTruncated>false</IsTruncated>${keys}</ListBucketResult>`;
    const { provider, calls } = build([
      (req) => {
        if (req.method === "GET") {
          // Only the current prefix holds objects; the legacy prefix lists empty.
          const holdsObjects = decodeURIComponent(req.url).includes(`prefix=${prefix}/`);
          return {
            status: 200,
            body: Buffer.from(
              holdsObjects
                ? listXml
                : "<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>",
            ),
          };
        }
        return { status: 200, body: Buffer.from("<DeleteResult/>") };
      },
    ]);
    provider.removeNamespace("0123");
    const deletes = calls.filter((c) => c.request.method === "POST");
    expect(deletes).toHaveLength(2);
    // Both batches carry a content-md5 (required by DeleteObjects).
    expect(deletes[0].request.headers["content-md5"]).toBeTruthy();
    // The bucket appears exactly once in the path (no bucket/bucket).
    expect(deletes[0].request.url).toContain(`/${CRED.bucket}?delete`);
    expect(deletes[0].request.url).not.toContain(`${CRED.bucket}/${CRED.bucket}`);
    // 1000 + 500 objects across the two calls.
    const count = (buf?: Buffer) => ((buf?.toString() ?? "").match(/<Object>/g) ?? []).length;
    expect(count(deletes[0].request.body) + count(deletes[1].request.body)).toBe(1500);
  });

  it("SIZE uses a signed HEAD and reads content-length", () => {
    const { provider, calls } = build([
      () => ({ status: 200, headers: { "content-length": "1234" } }),
    ]);
    expect(provider.size?.("0123", "a.png")).toBe(1234);
    expect(calls[0].request.method).toBe("HEAD");
  });

  it("omits localPath — a remote provider has no file on this machine", () => {
    const { provider } = build([() => ({ status: 200 })]);
    expect(provider.localPath).toBeUndefined();
  });
});

describe("Neon registers and integrates with the #0659 fallback", () => {
  it("is a registered provider id", () => {
    expect(getStorageProviderFactory("neon")).not.toBeNull();
    expect(listStorageProviderIds()).toContain("neon");
  });

  it("falls back to local when Neon's credentials are absent", () => {
    // The registered factory reads the real environment; strip the Neon vars so
    // the test is deterministic regardless of the machine's `.env`.
    const saved: Record<string, string | undefined> = {};
    for (const name of Object.keys(process.env)) {
      if (name.startsWith("REPOOS_NEON_STORAGE_")) {
        saved[name] = process.env[name];
        delete process.env[name];
      }
    }
    try {
      const status = describeStorage("neon", "/repo/work");
      expect(status).toMatchObject({ configured: "neon", effective: "local", available: false });
      expect(status.reason).toContain("isn't configured yet");
    } finally {
      for (const [k, v] of Object.entries(saved)) process.env[k] = v;
    }
  });

  it("resolves Neon as effective when its credentials are complete", () => {
    const saved = { ...process.env };
    Object.assign(process.env, {
      [NEON_ENDPOINT_ENV]: "https://br-x.neon.tech",
      [NEON_REGION_ENV]: "us-east-2",
      [NEON_BUCKET_ENV]: "bucket",
      [NEON_ACCESS_KEY_ID_ENV]: "key",
      [NEON_SECRET_ACCESS_KEY_ENV]: "secret",
      [NEON_REPOSITORY_ID_ENV]: "repo-example",
    });
    try {
      const { effective, available, provider } = resolveStorageProvider("/repo/work", "neon");
      expect(available).toBe(true);
      expect(effective).toBe("neon");
      expect(provider.id).toBe("neon");
    } finally {
      for (const name of [
        NEON_ENDPOINT_ENV,
        NEON_REGION_ENV,
        NEON_BUCKET_ENV,
        NEON_ACCESS_KEY_ID_ENV,
        NEON_SECRET_ACCESS_KEY_ENV,
        NEON_REPOSITORY_ID_ENV,
      ]) {
        delete process.env[name];
        if (saved[name] !== undefined) process.env[name] = saved[name];
      }
    }
  });
});
