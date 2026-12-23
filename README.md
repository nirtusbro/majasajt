# Maja Pavić portfolio

A static site: plain HTML, CSS and a little JavaScript. There is nothing to install or build.

## Before going live

Search and replace these across all files (they appear on the home page and in every project's footer):

| Placeholder | Replace with |
| --- | --- |
| `YOUR_EMAIL` | the full email address |
| `YOUR_LINKEDIN` | the LinkedIn profile name, the part after `/in/` |
| `YOUR_INSTAGRAM` | the Instagram username |

## Preview locally

```
npx serve
```

or `python -m http.server`, then open the address it prints.

## Deploy to GitHub Pages

1. Create an empty repository on GitHub.
2. In this folder, run, using your own repository address:

   ```
   git init -b main
   git add .
   git commit -m "Portfolio site"
   git remote add origin https://github.com/USERNAME/REPOSITORY.git
   git push -u origin main
   ```

3. On GitHub, open Settings, then Pages. Under "Build and deployment" choose "Deploy from a branch", then `main` and `/ (root)`, and save.

The site appears at `https://USERNAME.github.io/REPOSITORY/`. All paths are relative, so it also works from a `USERNAME.github.io` repository or a custom domain without changes.

## Structure

```
index.html          home page
work/<project>/     one page per project
css/style.css       all styles; colours are at the top
js/main.js          discipline preview and filter on the home page
img/                artwork; -800 files are the smaller versions for phones
fonts/              Instrument Sans and EB Garamond (SIL Open Font License)
404.html            shown for unknown addresses
.nojekyll           tells GitHub Pages to serve the files as they are
```
