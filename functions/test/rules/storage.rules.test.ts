/**
 * Cloud Storage rules tests — contract v1 §5 (ruling D-4).
 *
 * Four prefixes only. Server-only prefixes must be denied to every client,
 * including org admins (the Admin SDK is the only writer).
 *
 * Requires the emulator suite: npm run test:rules
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { deleteObject, getBytes, ref, uploadBytes } from "firebase/storage";
import { doc, setDoc } from "firebase/firestore";

let testEnv: RulesTestEnvironment;

const PROJECT_ID = "demo-aurelith";
const RULES_PATH = resolve(__dirname, "../../../storage.rules");
const BUCKET_URL = `gs://${PROJECT_ID}.appspot.com`;
const ORG_A = "org-a";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TEXT_BYTES = new TextEncoder().encode("hello");

const DOC_PATH = `orgs/${ORG_A}/documents/doc-1/file.pdf`;
const AVATAR_PATH = "users/member-1/avatars/me.png";

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync(resolve(__dirname, "../../../firestore.rules"), "utf8"),
      host: "127.0.0.1",
      port: 8080,
    },
    storage: {
      rules: readFileSync(RULES_PATH, "utf8"),
      host: "127.0.0.1",
      port: 9199,
    },
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.clearStorage();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const memberships: Array<[string, string[]]> = [
      ["member-1", ["org.member"]],
      ["admin-1", ["org.admin"]],
      ["viewer-1", ["project.viewer"]],
      ["billing-1", ["org.billing"]],
    ];
    for (const [uid, roleIds] of memberships) {
      await setDoc(doc(db, "organizations", ORG_A, "memberships", uid), {
        uid,
        orgId: ORG_A,
        roleIds,
        status: "active",
      });
    }
    for (const [documentId, uploadedBy] of [
      ["doc-1", "member-1"],
      ["doc-2", "member-1"],
      ["doc-3", "member-1"],
      ["doc-4", "member-1"],
      ["doc-admin", "admin-1"],
    ] as const) {
      await setDoc(doc(db, "documents", documentId), {
        documentId,
        orgId: ORG_A,
        collectionId: "collection-1",
        uploadedBy,
      });
    }
    await setDoc(doc(db, "tasks", "task-1"), {
      taskId: "task-1",
      orgId: ORG_A,
      createdBy: "member-1",
    });
  });
});

function storageFor(uid: string) {
  return testEnv.authenticatedContext(uid).storage(BUCKET_URL);
}

describe("org documents prefix", () => {
  it("lets a contributor upload an allowed document", async () => {
    await assertSucceeds(
      uploadBytes(ref(storageFor("member-1"), DOC_PATH), TEXT_BYTES, {
        contentType: "application/pdf",
      }),
    );
  });

   it("lets org members read a document", async () => {
    await uploadBytes(ref(storageFor("admin-1"), `orgs/${ORG_A}/documents/doc-admin/file.pdf`), TEXT_BYTES, {
       contentType: "application/pdf",
     });
    await assertSucceeds(getBytes(ref(storageFor("viewer-1"), `orgs/${ORG_A}/documents/doc-admin/file.pdf`)));
   });

  it("denies non-members write and read", async () => {
    await assertFails(
      uploadBytes(ref(storageFor("outsider"), DOC_PATH), TEXT_BYTES, {
        contentType: "application/pdf",
      }),
    );
    await uploadBytes(ref(storageFor("admin-1"), `orgs/${ORG_A}/documents/doc-admin/file.pdf`), TEXT_BYTES, {
       contentType: "application/pdf",
     });
    await assertFails(getBytes(ref(storageFor("outsider"), `orgs/${ORG_A}/documents/doc-admin/file.pdf`)));
  });

  it("denies read-only roles from uploading", async () => {
    for (const uid of ["viewer-1", "billing-1"]) {
      await assertFails(
        uploadBytes(ref(storageFor(uid), `orgs/${ORG_A}/documents/doc-2/x.md`), TEXT_BYTES, {
          contentType: "text/markdown",
        }),
      );
    }
  });

  it("denies content types outside the allowlist", async () => {
    for (const contentType of [
      "application/zip",
      "application/javascript",
      "text/html",
      "image/svg+xml",
    ]) {
      await assertFails(
        uploadBytes(ref(storageFor("member-1"), `orgs/${ORG_A}/documents/doc-3/x.bin`), TEXT_BYTES, {
          contentType,
        }),
      );
    }
  });

  it("accepts each allowed document type", async () => {
    const allowed: Array<[string, string]> = [
      ["a.pdf", "application/pdf"],
      ["b.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["c.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
      ["d.txt", "text/plain"],
      ["e.md", "text/markdown"],
      ["f.csv", "text/csv"],
      ["g.png", "image/png"],
      ["h.jpeg", "image/jpeg"],
      ["i.webp", "image/webp"],
    ];
    for (const [fileName, contentType] of allowed) {
      await assertSucceeds(
        uploadBytes(ref(storageFor("member-1"), `orgs/${ORG_A}/documents/doc-4/${fileName}`), TEXT_BYTES, {
          contentType,
        }),
      );
    }
  });

  it("requires the documentId segment (no two-segment paths)", async () => {
    await assertFails(
      uploadBytes(ref(storageFor("member-1"), `orgs/${ORG_A}/documents/loose.pdf`), TEXT_BYTES, {
        contentType: "application/pdf",
      }),
    );
  });
  it("prevents cross-user overwrite and client deletion", async () => {
    await uploadBytes(ref(storageFor("member-1"), DOC_PATH), TEXT_BYTES, { contentType: "application/pdf" });
    await assertFails(
      uploadBytes(ref(storageFor("admin-1"), DOC_PATH), TEXT_BYTES, { contentType: "application/pdf" }),
    );
    await assertFails(deleteObject(ref(storageFor("member-1"), DOC_PATH)));
  });

  it("allows task attachments only with the authenticated uploader metadata", async () => {
    const path = `orgs/${ORG_A}/documents/task-1/file.pdf`;
    await assertSucceeds(
      uploadBytes(ref(storageFor("member-1"), path), TEXT_BYTES, {
        contentType: "application/pdf",
        customMetadata: { uploadedBy: "member-1" },
      }),
    );
    await assertFails(
      uploadBytes(ref(storageFor("admin-1"), path), TEXT_BYTES, { contentType: "application/pdf" }),
    );
  });
 });

describe("avatars prefix", () => {
  it("lets a user upload their own avatar", async () => {
    await assertSucceeds(
      uploadBytes(ref(storageFor("member-1"), AVATAR_PATH), PNG_BYTES, {
        contentType: "image/png",
      }),
    );
    await assertSucceeds(getBytes(ref(storageFor("member-1"), AVATAR_PATH)));
  });

  it("denies another user's avatar regardless of org role", async () => {
    await uploadBytes(ref(storageFor("admin-1"), "users/admin-1/avatars/me.png"), PNG_BYTES, {
      contentType: "image/png",
    });
    await assertFails(getBytes(ref(storageFor("member-1"), "users/admin-1/avatars/me.png")));
    await assertFails(
      uploadBytes(ref(storageFor("admin-1"), "users/member-1/avatars/theirs.png"), PNG_BYTES, {
        contentType: "image/png",
      }),
    );
  });

  it("denies non-image avatars", async () => {
    await assertFails(
      uploadBytes(ref(storageFor("member-1"), "users/member-1/avatars/x.svg"), TEXT_BYTES, {
        contentType: "image/svg+xml",
      }),
    );
    await assertFails(
      uploadBytes(ref(storageFor("member-1"), "users/member-1/avatars/x.pdf"), TEXT_BYTES, {
        contentType: "application/pdf",
      }),
    );
  });

  it("denies unauthenticated uploads", async () => {
    const storage = testEnv.unauthenticatedContext().storage(BUCKET_URL);
    await assertFails(
      uploadBytes(ref(storage, AVATAR_PATH), PNG_BYTES, { contentType: "image/png" }),
    );
  });

  it("lets the owner delete their avatar", async () => {
    await uploadBytes(ref(storageFor("member-1"), AVATAR_PATH), PNG_BYTES, {
      contentType: "image/png",
    });
    await assertSucceeds(deleteObject(ref(storageFor("member-1"), AVATAR_PATH)));
  });
});

describe("server-only prefixes", () => {
  it("denies chunk batches to every client, including admins", async () => {
    for (const uid of ["member-1", "admin-1"]) {
      await assertFails(
        uploadBytes(
          ref(storageFor(uid), `orgs/${ORG_A}/collections/col-1/batch-001.jsonl`),
          TEXT_BYTES,
          { contentType: "text/plain" },
        ),
      );
      await assertFails(
        getBytes(ref(storageFor(uid), `orgs/${ORG_A}/collections/col-1/batch-001.jsonl`)),
      );
    }
  });

  it("denies export bundles to every client", async () => {
    for (const uid of ["member-1", "admin-1"]) {
      await assertFails(
        uploadBytes(ref(storageFor(uid), `orgs/${ORG_A}/exports/export-1.zip`), TEXT_BYTES, {
          contentType: "application/zip",
        }),
      );
      await assertFails(
        getBytes(ref(storageFor(uid), `orgs/${ORG_A}/exports/export-1.zip`)),
      );
    }
  });
});

describe("account export prefix", () => {
  it("is server-only even for the account owner", async () => {
    const path = "users/member-1/exports/task-1.zip";
    await assertFails(
      uploadBytes(ref(storageFor("member-1"), path), TEXT_BYTES, { contentType: "application/zip" }),
    );
    await assertFails(getBytes(ref(storageFor("member-1"), path)));
    await assertFails(getBytes(ref(storageFor("admin-1"), path)));
  });
});

describe("global deny", () => {
  it("blocks paths outside the declared prefixes", async () => {
    for (const path of ["public/logo.png", "random/file.bin", `orgs/${ORG_A}/other/x.png`]) {
      await assertFails(
        uploadBytes(ref(storageFor("member-1"), path), PNG_BYTES, { contentType: "image/png" }),
      );
      await assertFails(getBytes(ref(storageFor("member-1"), path)));
    }
  });
});

describe("voice prefix", () => {
  const voicePath = (name: string, orgId = ORG_A) => `orgs/${orgId}/voice/${name}`;

  it("lets a contributor upload every allowlisted audio type", async () => {
    const allowed: Array<[string, string]> = [
      ["note.mp3", "audio/mpeg"],
      ["note.wav", "audio/wav"],
      ["note-x.wav", "audio/x-wav"],
      ["note.ogg", "audio/ogg"],
      ["note.webm", "audio/webm"],
      ["note.mp4", "audio/mp4"],
    ];
    for (const [name, contentType] of allowed) {
      await assertSucceeds(
        uploadBytes(ref(storageFor("member-1"), voicePath(name)), TEXT_BYTES, { contentType, customMetadata: { uploadedBy: "member-1" } }),
      );
    }
    await assertSucceeds(getBytes(ref(storageFor("viewer-1"), voicePath("note.mp3"))));
  });

  it("denies content types outside the audio allowlist", async () => {
    for (const contentType of ["text/plain", "image/png", "video/mp4", "application/octet-stream"]) {
      await assertFails(
        uploadBytes(ref(storageFor("member-1"), voicePath("bad.bin")), TEXT_BYTES, { contentType }),
      );
    }
  });

  it("denies read-only roles and non-members", async () => {
     await uploadBytes(ref(storageFor("admin-1"), voicePath("admin.mp3")), TEXT_BYTES, {
       contentType: "audio/mpeg",
      customMetadata: { uploadedBy: "admin-1" },
     });
    for (const uid of ["viewer-1", "billing-1", "outsider"]) {
      await assertFails(
        uploadBytes(ref(storageFor(uid), voicePath(`by-${uid}.mp3`)), TEXT_BYTES, {
          contentType: "audio/mpeg",
        }),
      );
    }
    await assertFails(getBytes(ref(storageFor("outsider"), voicePath("admin.mp3"))));
  });

  it("denies cross-tenant writes and reads", async () => {
    await assertFails(
      uploadBytes(ref(storageFor("member-1"), voicePath("theirs.mp3", "org-b")), TEXT_BYTES, {
        contentType: "audio/mpeg",
      }),
    );
    await assertFails(getBytes(ref(storageFor("member-1"), voicePath("theirs.mp3", "org-b"))));
  });

  it("requires the flat single-segment path", async () => {
    await assertFails(
      uploadBytes(ref(storageFor("member-1"), `orgs/${ORG_A}/voice/sub/nested.mp3`), TEXT_BYTES, {
        contentType: "audio/mpeg",
      }),
    );
  });

  it("accepts exactly 25 MiB and refuses one byte more", async () => {
    const atLimit = new Uint8Array(25 * 1024 * 1024);
    await assertSucceeds(
       uploadBytes(ref(storageFor("member-1"), voicePath("limit.mp3")), atLimit, {
         contentType: "audio/mpeg",
        customMetadata: { uploadedBy: "member-1" },
       }),
    );
    const overLimit = new Uint8Array(25 * 1024 * 1024 + 1);
    await assertFails(
      uploadBytes(ref(storageFor("member-1"), voicePath("over.mp3")), overLimit, {
        contentType: "audio/mpeg",
      }),
    );
  }, 30_000);
});

describe("document images prefix", () => {
  const imagePath = (name: string) => `orgs/${ORG_A}/images/doc-1/${name}`;

  it("lets contributors upload png/jpeg/webp and members read", async () => {
    for (const [name, contentType] of [
      ["a.png", "image/png"],
      ["b.jpg", "image/jpeg"],
      ["c.webp", "image/webp"],
    ] as const) {
      await assertSucceeds(
        uploadBytes(ref(storageFor("member-1"), imagePath(name)), PNG_BYTES, { contentType }),
      );
    }
    await assertSucceeds(getBytes(ref(storageFor("viewer-1"), imagePath("a.png"))));
  });

  it("denies non-image types, read-only roles and other tenants", async () => {
    for (const contentType of ["image/svg+xml", "application/pdf", "video/mp4"]) {
      await assertFails(
        uploadBytes(ref(storageFor("member-1"), imagePath("bad.bin")), TEXT_BYTES, { contentType }),
      );
    }
    for (const uid of ["viewer-1", "billing-1", "outsider"]) {
      await assertFails(
        uploadBytes(ref(storageFor(uid), imagePath(`by-${uid}.png`)), PNG_BYTES, {
          contentType: "image/png",
        }),
      );
    }
    await assertFails(
      uploadBytes(ref(storageFor("member-1"), `orgs/org-b/images/doc-1/x.png`), PNG_BYTES, {
        contentType: "image/png",
      }),
    );
  });

  it("refuses images over 20 MiB", async () => {
    const overLimit = new Uint8Array(20 * 1024 * 1024 + 1);
    await assertFails(
      uploadBytes(ref(storageFor("member-1"), imagePath("huge.png")), overLimit, {
        contentType: "image/png",
      }),
    );
  }, 30_000);
});

describe("document videos prefix", () => {
  const videoPath = (name: string) => `orgs/${ORG_A}/videos/doc-1/${name}`;

  it("lets contributors upload mp4/webm and members read", async () => {
    for (const [name, contentType] of [
      ["a.mp4", "video/mp4"],
      ["b.webm", "video/webm"],
    ] as const) {
      await assertSucceeds(
        uploadBytes(ref(storageFor("member-1"), videoPath(name)), TEXT_BYTES, { contentType }),
      );
    }
    await assertSucceeds(getBytes(ref(storageFor("viewer-1"), videoPath("a.mp4"))));
  });

  it("denies non-video types, read-only roles and other tenants", async () => {
    for (const contentType of ["video/quicktime", "audio/mpeg", "application/octet-stream"]) {
      await assertFails(
        uploadBytes(ref(storageFor("member-1"), videoPath("bad.bin")), TEXT_BYTES, { contentType }),
      );
    }
    for (const uid of ["viewer-1", "billing-1", "outsider"]) {
      await assertFails(
        uploadBytes(ref(storageFor(uid), videoPath(`by-${uid}.mp4`)), TEXT_BYTES, {
          contentType: "video/mp4",
        }),
      );
    }
    await assertFails(
      uploadBytes(ref(storageFor("member-1"), `orgs/org-b/videos/doc-1/x.mp4`), TEXT_BYTES, {
        contentType: "video/mp4",
      }),
    );
  });
});
