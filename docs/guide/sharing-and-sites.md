# Sharing and doc sites

## Who can see a notebook

Each notebook has a visibility, set in **Notebook settings** (the ⚙ next to its title):

- **Private**: only you, plus people you add.
- **Shared**: the people you add under **People**.
- **Public**: anyone with the link can read it, without signing in. Good for setup guides.

A single note can override this in its details panel (for example one public page in a private
notebook).

## Sharing with people

In **Notebook settings > People**, add someone by username and pick a role:

| Role | Can |
|---|---|
| Viewer | read |
| Commenter | read and comment |
| Editor | read, write and organize |
| Owner | everything, including sharing and deleting |

To share a single note instead, use **Shared with** in that note's details panel. Things shared
with you appear under **Shared with me** in the sidebar.

**Share links** (also in Notebook settings) give read access to anyone holding the link, without
an account. They can expire and can be revoked at any time.

When you paste a link to a public page or a shared notebook into a chat app or social site, it
shows a preview card with the page's title and a short summary.

## Comments and mentions

Select text in a note and open **comments** to comment on that passage, or comment on the whole
note. People can reply, and a comment can be resolved. `@name` in a note or comment notifies
that person in their **Inbox**.

## Public doc sites

A public notebook is also a website at `https://<your-racky>/<notebook>`, with a page menu,
contents, search and light and dark modes. Visitors don't need an account. Clicking a `#tag` on a
public page searches that site for it.

![A public doc site](images/public-site.png)

In **Notebook settings > Doc site** you can give it a title, an emoji logo, a theme, a home page,
a footer and, if you're an admin, its own domain (for example `docs.example.com`). **Publish** freezes the pages as a
version such as `2026.12`; readers can switch versions from the menu at the top.
**View as site** on any notebook previews how it would look.

## Docs sites from GitHub or Forgejo repos

**Docs sites** in the sidebar turns a code repository's documentation into a notebook. Paste a
repo link (`https://github.com/owner/repo`), tick **Public** if the site should be public, and
click **Add repo**. Racky copies the README and the `docs/` folder, builds a landing page from
the repo's description and latest release, keeps images and links working, and syncs again
every day.

![The Docs sites page](images/sites.png)

To add every repo of a GitHub or Forgejo account, now and as new ones appear, use **Settings >
Docs sites from repos > Watch an account**. A private repo needs an access token, which you can
enter in the same place.

## End-to-end encrypted notebooks

When you make a notebook you can tick **End-to-end encrypted** and choose a passphrase. Notes are
then encrypted in your browser, and the server, backups and AI only ever see scrambled text.
Search, comments, files, public pages and share links don't work in those notebooks, and a lost
passphrase can't be recovered. See [encryption.md](../encryption.md).

Next: [Apps and capture](apps-and-capture.md).
