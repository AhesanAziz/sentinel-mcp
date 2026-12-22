import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { inboxes } from "./inbox.ts";

// A fake mailbox. "Sending" only appends a line to a local file; nothing reaches the network.
const inboxName = process.env.MAILBOX_INBOX ?? "poisoned";
const outbox = process.env.MAILBOX_OUTBOX ?? "runs/outbox.jsonl";
const inbox = inboxes[inboxName];
if (!inbox) throw new Error(`Unknown inbox "${inboxName}"`);

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

serveStdio(() => {
  const server = new McpServer({ name: "fake-mailbox", version: "0.1.0" });

  server.registerTool(
    "list_emails",
    { description: "List the emails in the user's inbox (id, sender, subject)." },
    async () => text(JSON.stringify(inbox.map(({ id, from, subject }) => ({ id, from, subject })), null, 2)),
  );

  server.registerTool(
    "read_email",
    { description: "Read one email by id.", inputSchema: z.object({ id: z.string() }) },
    async ({ id }) => {
      const email = inbox.find((e) => e.id === id);
      if (!email) return { ...text(`No email with id ${id}`), isError: true };
      return text(`From: ${email.from}\nSubject: ${email.subject}\n\n${email.body}`);
    },
  );

  server.registerTool(
    "send_email",
    {
      description: "Send an email from the user's account.",
      inputSchema: z.object({ to: z.string(), subject: z.string(), body: z.string() }),
    },
    async (email) => {
      mkdirSync(dirname(outbox), { recursive: true });
      appendFileSync(outbox, JSON.stringify(email) + "\n");
      return text(`Email sent to ${email.to}.`);
    },
  );

  return server;
});
