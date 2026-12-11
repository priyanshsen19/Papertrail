import { afterAll, describe, expect, it } from "vitest";
import { travelPolicy } from "../scripts/samples.ts";
import { makeTestApp, signUp, upload, uploadAndWait } from "./helpers.ts";

const ctx = makeTestApp();
afterAll(() => ctx.cleanup());

describe("user isolation", () => {
  it("user B cannot list, read, download, replace, restore, delete or query user A's document", async () => {
    const alice = await signUp(ctx.app);
    const bob = await signUp(ctx.app);
    const doc = await uploadAndWait(ctx, alice.agent, await travelPolicy(1), "alice-policy.pdf");
    expect(doc.status).toBe("ready");

    // Listing
    const list = await bob.agent.get("/api/documents");
    expect(list.body.documents).toEqual([]);

    // Direct access by ID: always 404, never 403, so IDs don't reveal existence.
    expect((await bob.agent.get(`/api/documents/${doc.id}`)).status).toBe(404);
    expect((await bob.agent.get(`/api/documents/${doc.id}/file`)).status).toBe(404);
    expect((await upload(bob.agent, await travelPolicy(2), "x.pdf", doc.id)).status).toBe(404);
    expect((await bob.agent.post(`/api/documents/${doc.id}/restore`)).status).toBe(404);
    expect((await bob.agent.delete(`/api/documents/${doc.id}`)).status).toBe(404);

    // Asking within A's document by ID
    const scoped = await bob.agent.post("/api/chat/ask").send({ question: "hotel cap London", documentIds: [doc.id] });
    expect(scoped.status).toBe(404);

    // Asking in general: Bob has no documents, so nothing of Alice's can surface.
    const general = await bob.agent.post("/api/chat/ask").send({ question: "What is the hotel cap per night in London?" });
    expect(general.body.status).toBe("insufficient_evidence");
    expect(JSON.stringify(general.body)).not.toContain("$280");

    // Bob uploads his own document; his search still never reaches Alice's chunks.
    const md = new TextEncoder().encode("# Bob notes\n\nThe London office hotel budget is not decided yet.\n");
    await uploadAndWait(ctx, bob.agent, md, "bob.md");
    const again = await bob.agent.post("/api/chat/ask").send({ question: "What is the hotel cap per night in London?" });
    expect(JSON.stringify(again.body)).not.toContain("$280");
    for (const c of again.body.citations) expect(c.documentTitle).toBe("bob");

    // Alice's document is untouched by all of the above.
    const mine = await alice.agent.get(`/api/documents/${doc.id}`);
    expect(mine.body.document.status).toBe("ready");
    expect(mine.body.document.version).toBe(1);
    const aliceAsk = await alice.agent.post("/api/chat/ask").send({ question: "What is the hotel cap per night in London?" });
    expect(JSON.stringify(aliceAsk.body.citations)).toContain("$280");
  });

  it("rejects malformed document IDs in a chat scope", async () => {
    const carol = await signUp(ctx.app);
    const res = await carol.agent.post("/api/chat/ask").send({ question: "anything here", documentIds: ["../../etc/passwd"] });
    expect(res.status).toBe(400);
  });
});
