# Using LLM Dev Kit: documents and chat

This guide covers the current version on `main`. It is for two kinds of
people:

- **The host** runs the stack, adds documents and lets other people in. This
  needs a terminal, Docker and Ollama.
- **Everyone else** signs in and chats in the browser. No setup is needed.

If the stack is not running yet, the host starts with [setup.md](setup.md).

## How it works

The host uploads PDFs. Each one is split into chunks, embedded on the host's
machine with `nomic-embed-text`, and stored in a single index that every user
shares. When someone asks a question, the three closest chunks are retrieved,
and the model is told to answer from those chunks only.

## For the host

The first account created on a new install is the **admin**. Register yours
before anyone else does.

Every command below needs a personal API key. In the web app, open the account
menu (bottom left) → **API keys** → **Create**, copy the key (it is shown
once), and keep it in a variable:

```bash
KEY=sk-ldk-...
```

### Add documents

**Admins** can upload in the app: account menu → **Admin** → **Documents**,
then drop PDFs onto the page. Cached answers are cleared after each upload.

Anyone with the `user` role can also upload from the command line:

```bash
curl -H "Authorization: Bearer $KEY" -F "file=@handbook.pdf" \
  http://localhost:8080/api/rag/ingest/pdf
# {"chunks":12}
```

- **PDF only, up to 64 MB per file.** Text is read from the PDF's text layer
  and there is no OCR: scanned pages add nothing, and a PDF with no text at
  all is refused with a 400.
- **Parsing has limits too.** A PDF can cost far more to read than its size
  suggests, so a file with more than 2,000 pages, more than 4 million
  characters of text, or that takes longer than 60 seconds to read is refused
  with a 400 saying which limit it hit, and so is a document that would split
  into more than 10,000 chunks. Split a very large document into parts. The
  limits are the `loader.pdf` plugin's `max_pages`, `max_chars` and
  `max_seconds` settings.
- **Uploading the same file twice indexes it twice.** To replace a document,
  clear the index and upload everything again.
- **Cached answers follow the documents.** Answers are cached for an hour by
  question, model and document revision. Every upload and every index clear
  starts a new revision, so a repeated question is answered from the current
  documents. You can still empty the cache by hand:

  ```bash
  curl -X POST -H "Authorization: Bearer $KEY" http://localhost:8080/api/rag/cache/clear
  ```
- **A vector-store outage is an error.** If the index cannot be searched, chat
  returns `503` instead of answering without your documents.

### Check and clear the index

These need the admin role. The same actions are on **Admin** → **Documents**
in the app; clearing the index there asks you to type `clear` first.

```bash
# how many chunks are indexed
curl -H "Authorization: Bearer $KEY" http://localhost:8080/api/rag/documents/stats

# remove every document, for every user
curl -X POST -H "Authorization: Bearer $KEY" http://localhost:8080/api/rag/documents/clear
```

There is no way to remove a single document.

### Watch usage and answer quality

**Admin** → **Observability** shows how the chat is used and which answers
went wrong. It reads the app's own database and needs no extra services.

- **Usage:** answers, tokens, response time (p50 and p95), time to the first
  word, error rate and ratings for the last 24 hours, 7 days or 30 days. It
  breaks them down by day, by model and by the heaviest users. Token counts
  appear only when the model backend reports them (core-api, Ollama and most
  OpenAI-compatible servers do). Otherwise the page shows "—".
- **Requests:** every answer, newest first, with its tokens, timing, flags and
  rating. Open one to read the question, the answer and its sources. **Each
  opening is written to the audit log**, so admins cannot read conversations
  without leaving a record.
- **Feedback:** answers someone rated 👎, and answers the app flagged by
  itself.

The app flags an answer, without asking a model, when it:

| Flag | Meaning |
| --- | --- |
| Error | The model backend failed. |
| Cut off | The answer stopped early. |
| No sources | Answering from documents, but nothing relevant was found. |
| No citations | Passages were found, but the answer cites none of them. |
| Slow | It took longer than `OBS_SLOW_MS` (default `20000`, in milliseconds). |

Only chats in this app are counted. Requests sent straight to the API with a
key are not.

### Roles

| Role | Can |
| --- | --- |
| `viewer` | chat |
| `user` | chat and add documents |
| `admin` | everything, including clearing the index and the cache |

Everyone after the first account is a `user`. To change someone's role, open
the account menu → **Admin** → **Users**. The instance always keeps at least
one admin.

The admin console has its own navigation, separate from the chat:

| Page | What it is for |
| --- | --- |
| **Overview** | Totals, questions per day for the last two weeks, the 50 heaviest user-and-model pairs by messages, service status, newest accounts |
| **Users** | Search people, filter by role, change roles |
| **API keys** | Every user's keys, with when each was last used; revoke a lost one |
| **Documents** | Upload PDFs, see indexed chunks and cached answers, clear the cache or the index, and review recent uploads (status, chunks, time taken, any error) |
| **Audit log** | Who changed what: role changes, API key revocations, document uploads and clears. Newest first, filterable, and append-only |
| **Health & settings** | Each service's status, the configuration read from `.env` (including the rate limits in force), the models on offer grouped by where they run, the plugins each service has installed, and a link to Grafana when `GRAFANA_URL` is set |

### Let other people in

**On the same computer**, people open http://localhost:8080 and create an
account.

**From other computers on your network:**

1. In `.env`, set:

   ```bash
   GATEWAY_BIND=0.0.0.0
   WEB_PUBLIC_URL=http://<this-machine's-IP>:8080
   ```

   `WEB_PUBLIC_URL` must be the address people type into their browser. If it
   is left as `localhost`, sign-in redirects them to their own machine.
2. Run `docker compose up -d` to apply the change.
3. Send people the address so they can create accounts.
4. Once they have, set `ALLOW_REGISTRATION=false` and run
   `docker compose up -d` again, so nobody else can sign up. There is no
   invite system yet ([#17](https://github.com/sameeralam3127/llm-dev-kit/issues/17)).

Every API needs a session or an API key, so nobody without an account can use
your models or touch the index. Two things still need care:

- **Anyone who registers can add documents**, and documents are shared. Keep
  registration open only as long as it takes your team to sign up.
- **Single sign-on for a team.** Enable your team's identity provider in
  **Admin → Sign-in providers**. With registration closed, `AUTH_SSO_CREATE_USERS=true`
  lets an internal identity provider create accounts on first sign-in. It
  applies to every OpenID Connect provider you add, so anyone who can sign in
  to one of them gets an account: use it only with identity providers you
  control.

### Set up an internal OpenID Connect provider

1. As an admin, open **Admin → Sign-in providers** and choose the internal
   OpenID Connect card. Use **Add OpenID Connect provider** for another issuer.
2. Create a confidential web client at your identity provider and register
   the callback URL shown in the card. For example, a new provider named
   **Team SSO** with the ID suffix `team` on `https://chat.example.com` uses
   `https://chat.example.com/api/auth/callback/oidc-team`.
3. Enter the issuer URL, for example `https://login.example.com/realms/team`,
   and paste the client ID and secret. If the app reaches the same identity
   provider through a private network address, enter that server-side issuer
   URL too.
4. Enable the provider and save. Its named button appears on the sign-in page.
   GitHub and Google use the same setup flow with their own callback URLs
   and built-in issuers.

You can add as many providers as you need; each gets its own button.

### Microsoft Entra ID, Okta, GitLab or Auth0

In **Add OpenID Connect provider**, pick the service under **Provider type**.
It asks for one value, shows the issuer it makes, and fills in a display name
and provider ID you can change:

| Provider type | You enter | Issuer |
| --- | --- | --- |
| Microsoft Entra ID | Directory (tenant) ID, a GUID from the app registration's Overview | `https://login.microsoftonline.com/<tenant-id>/v2.0` |
| Okta | Okta domain, such as `company.okta.com` | `https://company.okta.com` |
| GitLab | `https://gitlab.com` (the default) or your GitLab's address | `https://gitlab.com` |
| Auth0 | Domain, such as `company.us.auth0.com` | `https://company.us.auth0.com/` |

For example, to add Microsoft Entra ID:

1. In the Entra admin center, register an application (web platform) and add
   the redirect URI shown in the dialog, such as
   `https://chat.example.com/api/auth/callback/oidc-entra`. Create a client
   secret.
2. In **Add OpenID Connect provider**, choose **Microsoft Entra ID**, paste the
   directory (tenant) ID, then the application (client) ID and the secret.
3. Enable the provider and click **Add provider**.

Entra ID needs the tenant ID itself: a domain name or `common` does not work,
because the issuer the tenant reports would not match. For an Okta custom
authorization server, choose **Custom** and enter its issuer, such as
`https://company.okta.com/oauth2/default`.

## For everyone: chatting

1. Open the address the host gives you, for example
   `http://192.168.1.20:8080`.
2. Create an account. Passwords need at least 10 characters, including a
   letter and a number.
3. Type a question and press **Enter**. **Shift + Enter** starts a new line.
   The answer appears as it is written; the stop button ends it early.

Useful while chatting:

- **Model:** pick one at the top right. Models run on the host's machine,
  **except those whose names end in `-cloud`**, which send your question and
  the matching document text to ollama.com.
- **Edit** one of your messages to rewind the conversation to that point.
  **Regenerate** an answer to try again; earlier answers stay reachable through
  the `‹ 2/3 ›` arrows.
- **Search:** <kbd>⌘K</kbd> (<kbd>Ctrl K</kbd> on Windows and Linux) searches
  all your chats. <kbd>⇧⌘O</kbd> starts a new chat and <kbd>⌘B</kbd> hides the
  sidebar.
- **Organise:** pin chats, or put them in folders from the sidebar.
- **Share:** the share button publishes a read-only copy of a chat. Anyone with
  the link can read it without signing in, until you turn sharing off.
- **Rate:** 👍 or 👎 under an answer tells the host how it went. A 👎 asks,
  optionally, what was wrong. Regenerating an answer clears its rating.

### What to expect from answers

- **When documents are indexed, answers come only from them.** If you ask about
  something the documents do not cover, the model says so instead of answering
  from general knowledge.
- **When no documents are indexed,** it works as a general assistant.
- **Ask specific questions.** Each answer sees only the three most relevant
  passages, so "summarise everything" over a large document set covers only a
  small part of it.
- **The chat does not show which document an answer came from.** Ask the model
  to quote the passage it used.

### Who can see what

- **Your chats are private to your account.** Other users cannot see them
  unless you share a link.
- **Documents are shared by everyone.** Anything one person's upload contains
  can appear in anyone's answer. Per-user documents arrive in Phase 5
  ([#15](https://github.com/sameeralam3127/llm-dev-kit/issues/15)).
- **The host can read everything.** Chats are stored in a database on the
  host's machine. Admins can open any answer from **Admin** → **Observability**,
  and each time they do, it is recorded in the audit log.

## Other ways to ask questions

Both of these use the same documents as the chat app.

- **Any OpenAI SDK or client**, such as Open WebUI or LangChain: point it at
  `http://<host>:8080/v1`, use the model `llama3.1`, and your own API key
  (account menu → **API keys**). See [Use it from code](../README.md#use-it-from-code).
- **Claude Desktop or another MCP client:** run
  `docker compose --profile mcp run --rm -T mcp` as the server command, with
  `LDK_API_KEY` set to your API key. It provides two tools, `ask_llm_dev_kit`
  and `list_models`. See [Use it from code](../README.md#use-it-from-code).

An API key acts as you, with your role. Revoke it from the same dialog; it
stops working within a minute.

## Current limits

| Limit | Planned in |
| --- | --- |
| PDFs only, uploaded from the command line | [#15](https://github.com/sameeralam3127/llm-dev-kit/issues/15) |
| One shared index; no deleting a single document; re-uploads duplicate | [#15](https://github.com/sameeralam3127/llm-dev-kit/issues/15) |
| When documents are indexed, every chat answers from them only | Not planned yet |
| No invites; the admin page has users, roles and health only | [#17](https://github.com/sameeralam3127/llm-dev-kit/issues/17) |
| `-cloud` models leave the machine | [#13](https://github.com/sameeralam3127/llm-dev-kit/issues/13) |
