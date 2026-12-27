# Maja Pavić portfolio

A static site: plain HTML, CSS and a little JavaScript. The pages are generated from `data/` by `build.js` (Node.js, nothing to install).

## Editing content

- **In the browser:** the admin page at `/admin/` (see below).
- **By hand:** run `git pull` first, since the admin commits to `main`. Change `data/site.json` or `data/projects.json`, run `node build.js`, commit and push.

Do not edit `index.html` or `work/*/index.html` by hand; the next build overwrites them. The build checks the data first, and if something is wrong it stops and the live site stays as it was.

## Preview locally

```
npx serve
```

or `python -m http.server`, then open the address it prints.

## Deploy to GitHub Pages

Every push to `main` runs `.github/workflows/deploy.yml`, which builds the pages and publishes them. This needs Settings → Pages → Build and deployment → Source set to **GitHub Actions**. All paths are relative, so a custom domain works without changes.

## Admin page (`/admin/`)

For projects (add, edit, reorder, delete), the About text, contact links, ID card and CV. Each publish is one commit on `main`, never forced, so it can be undone with `git revert`.

There is no password or secret in this repository. The page needs an access key: a GitHub **fine-grained** personal access token limited to this repository with **Contents: Read and write** and nothing else. The browser keeps it encrypted with a password chosen on first use (AES-GCM, PBKDF2-SHA256); each device is set up separately with the same token. To cut access off, delete the token on GitHub.

The repository the admin writes to is set at the top of `admin/admin.js` (`CFG`).

## Structure

```
data/site.json      About text, contact links, ID card, disciplines
data/projects.json  the projects, in home page order
build.js            checks the data and generates the pages
index.html          home page (generated)
work/<project>/     one page per project (generated)
admin/              the admin page
css/style.css       all styles; colours are at the top
js/main.js          discipline filter on the home page
img/                artwork; -800 files are the smaller versions for phones
img/social-share.png  picture shown when a link is shared (address set in build.js)
fonts/              Instrument Sans and EB Garamond (SIL Open Font License)
404.html            shown for unknown addresses
.nojekyll           tells GitHub Pages to serve the files as they are
```
