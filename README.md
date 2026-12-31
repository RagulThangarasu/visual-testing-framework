# Visual Compare

Exports a Figma design to JSON, then checks a stage site against it: text, styles, images, layout and pixels. Built on Playwright.

## Quick start

Requires Node 22.18 or later.

```sh
npm ci
npx playwright install chromium
npm run ui
```

Open http://127.0.0.1:4400. Restart the app after changing its code.

## The app

| Side menu | What it is for |
|---|---|
| **Pages** | One row per page: its desktop, tablet and mobile designs, its stage address, **Check**, and **Run check** for all selected pages |
| **Components** (not in the menu; open `/#components`) | Component checks, on a page of your site, in Storybook or on separate pages |
| **Results** | The checks run since the app started |
| **Figma connection** | The saved token, and the plugin for when the API limit is used up |
| **Devices** | Which screens each page is checked on |
| **Check settings** | What to check, how strict, pop-ups, browser windows |

**To check a page:** **+ Import from Figma** → add its design images → type the stage address in its row → **Check**.

### 1. Import from Figma

Click **+ Import from Figma**, paste a link, add your access token, and click **Export JSON**. The export runs in the background and writes a folder named after what you linked.

| Link | Exports |
|---|---|
| A file: its browser address, or `https://api.figma.com/v1/files/<key>` | Every page and frame |
| A page or frame: **Copy link to selection** | Only that |

A whole file is grouped by page:

```
exports/<File name>/
  file.json                    Figma's complete reply
  <Page name>/<Frame name>/    the files listed below
```

A page or frame export looks like this:

```
exports/<Page name>/
  index.json       what was exported, and when
  viewports.json   which design and files are used for desktop, tablet and mobile
  <Frame name>/    one sub-folder per frame (a single frame has no sub-folder)
    design.json    everything the design uses, in one clear file
    not-used.json  what is in the Figma data but not used, with the reason
    components.json  components of this frame, their viewport, variants and styles
    content.json   all text, with position
    styles.json    fonts, colours, text styles, box styles, named styles
    images.json    image layers and the files they use
    layout.json    position and size of every layer
    layers.json    the full layer tree, in Figma's format (the checks read this)
    images/        image files from Figma
    design.png     the design image you add
```

### Used and not used

| File | Contains |
|---|---|
| `design.json` | **Only what is seen in the frame:** colours (with where and how they are used, and the Figma style name), gradients with angle and stops, fonts, text styles, shadows and blurs, borders, corner radius, auto-layout gaps and padding, components and variants, images, prototype interactions, named styles, and every visible layer. Starts with a summary |
| `not-used.json` | Hidden layers, fully transparent layers, layers outside the frame, switched-off fills, strokes and effects, strokes of zero width, named styles only hidden layers use, and component states Figma defines but the frame does not place |

**The checks only compare what is used.** Nothing in `not-used.json` is looked for on the site, and unused text styles and zero-width strokes do not count towards the design's colours or fonts. Design variables are listed on layers by the property they set; Figma's API only gives their names to Enterprise plans.

- **Download ZIP** gives you the whole folder.
- A link is exported once. Later it is reused; **Export again** fetches fresh data and keeps your design images.
- The checks read `layers.json`. Editing the other JSON files does not change them.
- **Token:** Figma → Settings → Security → Personal access tokens, with read access to file content. It is kept in memory until the app stops, and never written to a file. To skip typing it, start with `FIGMA_TOKEN=... npm run ui`.

**Already have the JSON?** Save the reply yourself and add it under **I already downloaded the file JSON with curl**. It holds no image files.

```sh
curl -H "X-Figma-Token: $FIGMA_TOKEN" "https://api.figma.com/v1/files/<key>" -o file.json
```

### 2. Design images: one for each device

In the page table, click a page's Desktop, Tablet or Mobile cell to open its three slots. **×** on a cell clears it. You can drag PNG files from your computer onto a table cell, a slot, or a design in a slot (to replace its image). A Figma frame waiting for its image takes the picture first. The slot you use says which device a design is for; the picture's width says which screen.

| Slot | Design width | Checked on |
|---|---|---|
| Desktop | wider than 1200px | Desktop browsers |
| Tablet / iPad | 601–1200px | iPads and Android tablets |
| Mobile | up to 600px | iPhones and Android phones |

Fill a slot in either way:

| What you add | What is checked |
|---|---|
| **The Figma frame and its PNG.** Export a Figma page or section that holds all the frames, or use **Add the … frame from Figma** in the slot to add another frame's link. Then **Add image** (Export → PNG, 1x or 2x). A picture of a different frame is refused | Everything |
| **A PNG only** (drop it on the slot). Widths: mobile 1x–3x, others 1x–2x; end the file name with `@3x` to state another scale | Visual match and page health |

- **Replace image**, **Clear image** (keeps the Figma data), **Remove** (screenshots), **Remove frame** (frames added by link) and **Clear all images of this page** undo any of it.
- By default each design is checked on a device of its kind, at exactly its width (desktop in Chrome, tablet and mobile in Safari). If no listed device has that width, a screen of that size is created.

### Many pages

**One export folder is one page.** For each page of your site, export its Figma link, add its designs and check it once; the address is remembered. A link holding many pages (a whole file, say) is split by frame names without their device words: `Home - Desktop` and `Home - Mobile` are the page **Home**.

**Several links for one page** are kept together:

- A link whose frame has the same page name as an existing page, from the same Figma file, for a device that page does not have yet, **joins that page**. Names are compared without device words, capitals, punctuation or words like *page*: `About Us` and `About us page` are the same.
- Pages already listed separately that fit this rule are combined when the app starts, and the Pages view says so.
- Any two pages can be combined with **Combine with…** on a row.
- **View JSON files** on a row shows the page folder (with **Open folder**) and, for each device, its files: **View** (in the app), **Download**, **Update from Figma** (the image is kept), **Replace layers.json** (the other JSON files are rewritten from it) and **Delete design**, with **Undo**. Folders as they were are kept in `exports/.removed/`.
- **Remove** on a row removes the page with its designs and JSON, after asking. **Undo** brings it back, and a copy stays in `exports/.removed/`. **×** on a design cell only clears that image. Its JSON goes to `Added/<Device>/<Frame name>/` in the same folder.
- Pages listed twice have a **Combine into one page** button. For pages with different names, open the designs panel and choose **These designs belong to another page**. Copies of both folders are kept in `exports/.combined/`.
- **No doubled designs:** a screenshot of a width that a Figma frame already has becomes that frame's image. Adding a Figma frame where a screenshot of its width exists moves the picture to the frame. The same Figma frame is kept once.

```
exports/<Page name>/
  layers.json, content.json, styles.json, …     the first frame (here, desktop)
  design.png
  Added/Mobile/<Frame name>/                    the same files for the mobile frame
  Added/Tablet/<Frame name>/
  Screenshots/                                  pictures without Figma data
```

Select the pages to check (typing an address selects its row) and click **Run check**. Every design is checked on its own device. Results, the report and the ZIP are grouped by page. One run takes up to 90 checks.

### Importing without the API limit

An API import uses one call, one more if the design has images, and one more for component states. Figma limits these calls ([rate limits](https://developers.figma.com/docs/rest-api/rate-limits/), as read on 30 November 2026):

| Your seat | Calls to read files, layers and images |
|---|---|
| View or Collab | Up to 20 a month |
| Dev or Full | 10 to 20 a minute, depending on the plan |

The limit also depends on the plan the **file** belongs to: a file in a Starter team can be limited far more, even with a paid seat elsewhere. Figma can change these figures. When it refuses, the app says which seat and plan Figma reports.

**The plugin in `figma-plugin/` does not use the API**, so these limits do not apply to it. It makes the layers, text style names, component states, images and the design picture inside Figma.

1. Once: Figma desktop app → Plugins → Development → Import plugin from manifest → `figma-plugin/manifest.json`.
2. Select frames, run **Visual Compare Export**, download the file.
3. In the app: **+ Import from Figma → Import with the Figma plugin**, and add the file. For the typography guide, use **Choose File** on that screen.

A plugin file of a frame imported before updates that page, keeping its address and approvals; the Figma file must have the same name. Designs of components from a shared library are included only if Figma gives them; otherwise export the library's component page too.

**Components from a shared library.** When a page uses components from another (library) file, the import finds that file and reads their hover and pressed designs too: one more call for each component set to find its file, and one for each library file. Your token must be able to open the library. If it cannot, the import still works and says how many sets could not be read.

**A saved `curl` reply** can be added the same way (**I already downloaded the file JSON with curl**, or **Choose File** on the typography screen). Both kinds are read:

```
curl -H "X-Figma-Token: $FIGMA_TOKEN" "https://api.figma.com/v1/files/KEY" -o file.json
curl -H "X-Figma-Token: $FIGMA_TOKEN" "https://api.figma.com/v1/files/KEY/nodes?ids=ID" -o file.json
```

With your link left in the link box, only that frame or layer is read from the reply, and the same link is recognised later without Figma. `curl` uses the same API and limit. Never paste a token into a chat, a ticket or a file you share.

Every export, from the API or a saved reply, keeps Figma's reply as received in `file.json` beside the other JSON files.

The plugin needs edit access to the Figma file and has no network access. If the import is rejected, remove `"dev"` and the `capabilities` line from the manifest.

### Typography guide

Under **Setup → Typography guide**, paste the Figma link to your typography page or frame and click **Import guide**. The named text styles used there (`Desktop/H1`, `Desktop/Body copy` …) are saved in `exports/.typography/typography.json`: font, size, weight, line height and letter spacing.

- **Already exported** (the link is a page you imported, or a frame or layer inside one): its saved JSON is read and Figma is not called. Tick **Ask Figma again** to fetch it afresh.
- **Otherwise** it is fetched through the API (one or two calls) and written under `exports/.typography/` in the same files as a page: `layers.json`, `design.json`, `not-used.json`, `styles.json`, `content.json` and the rest.
- **Without the API** (limit used up): choose a file made by the plugin, or a saved reply of `GET /v1/files/<key>`.

The screen lists the JSON files with **View**, **Download** and **Open folder**.

While a guide is set, every check cross-checks each page text **by the name of its Figma text style**:

| Guide | This page in Figma | Your site | Result |
|---|---|---|---|
| 96px | 96px | 96px | As expected |
| 96px | 90px | 96px | Site is right, page design differs (does not fail the check) |
| 96px | 96px | 90px | Site is wrong |
| 96px | 90px | 90px | Site and page design differ from guide (the site fails) |

- The guide decides: a font finding then expects the guide’s value, and says what the page’s own design uses when that differs.
- Only text styles this page uses that the guide lacks are listed, with the guide style the site’s text looks like, if any. Text with no text style at all, and guide styles the page does not use, are left out: they say nothing about the page. Such text is still checked against its own design.
- **In Figma but not on the site** is always listed in the typography check, with or without a guide: each text of the design with no counterpart on the site (same width only) and what Figma expects of it, and each font (family and weight) of the design that no text on the site uses. Groups of the Figma checklist with items that are not found open by themselves.
- If the guide shows one name in several looks, the commonest is used and the screen says so.
- A text whose parts differ among themselves (some words bold) is not judged on that value. Size, line height and letter spacing are compared only on a screen with a design of the same width.
- **Remove guide** returns to comparing with each page’s design and keeps the JSON. After the typography changes in Figma, import again with **Ask Figma again** ticked.

### 3. Check

**Only what your Figma data describes is validated.**

| Checked | Not checked |
|---|---|
| Text, fonts, colours, effects, borders, layout, sizes and images that are in the export | Content, colours, fonts or pictures that are only on the site |
| Hover on the links and buttons whose Figma component has a hover design, such as buttons and carousel arrows (icon colour included) | Hover on anything else |
| Clicks on controls the design has, by their words or by an icon or layer in their place: accordions, arrows, dots, menu, **Cookie preferences** | Other controls, unless you list them under **Also click these elements** |
| Animations, only if the Figma prototype starts one by itself | Other animations |
| | Page health: sideways scrolling, script errors, broken images the design does not have |

The lists and examples below that mention extras, page health or every control describe the wider check, which the app does not run (it is available to code as `beyondFigma`).

**Every difference says why.** It names the file, Figma layer, id and value in the JSON, gives a sentence with what was measured on both sides, and marks it on both pictures: the item with its value, or for a space, the two items and the strip between them. A space or padding is reported only when the measured design agrees with the number the JSON writes. Distances and positions that Figma does not write down are not reported.

**Expected values.** Results and reports show, for each hover, the values read from your Figma JSON (and the Figma layer they come from) beside what the site showed, each marked ✓ or ✕. Active and focus appear only when the design draws them.

**Colours in logos and icons.** The Figma checklist also reads the colours written inside the SVG pictures the page shows, so a logo’s colour counts and the picture is named. Colours inside PNG or JPG pictures cannot be read.

A state is not applied to a copy that the design recolours or already draws in that state, because the design then says nothing about its hover.

The screen size comes from the design: a design about one screen tall is compared with the first screen, a taller one with the whole page.

**What to check** (under **Check settings**) — pick a quick choice, or tick any combination:

| Area | Values compared | Source |
|---|---|---|
| Wording | Each text layer is on the page with the same words; extra text on the page | JSON |
| Images | Present, the same picture and the designed size; not broken, pixelated, stretched or oversized | Site + JSON + design image |
| Fonts | Family, size, weight, line height, letter spacing, capitals | JSON |
| Colours | Text and background colour, gradients | JSON |
| Shadows and effects | Drop and inner shadows, layer and background blur | JSON |
| Borders and corners | Border width and colour, corner radius | JSON |
| Spacing | Distance below the item above; gaps and padding of Figma auto layout | JSON |
| Alignment | Left or right shift; side by side or stacked; alignment of text over several lines | JSON |
| Size | Width and height of styled blocks and images | JSON |
| Hover, active and animation | Hover, active (pressed) and focus designs, hover speed, clicks and approved states | JSON + states.json |
| Visual match | Screenshot against your uploaded image | Design image |

| Quick choice | Areas |
|---|---|
| Everything | All |
| **Design only** | All except Wording and Images |
| Content only | Wording and Images |

When Wording is not ticked, text with different words is matched by its position, so its design can still be checked. Text with no counterpart is listed as **not compared**. The visual match also reacts to wording changes, so untick it if the page's text differs on purpose.

| How strict | Spacing limit | Size and position limit | Fonts and colours |
|---|---|---|---|
| Standard | 8px | 4px | Should fix |
| Strict | 3px | 2px | Must fix |

- **Hide cookie banners and pop-ups** (on by default) applies to every screen size and browser. Hiding starts as the page loads and stays on, so banners that appear late or come back are covered too. Nothing is clicked, so nothing is accepted on the site. The report says what was hidden. Turn it off if the design includes one.
- **Also hide other elements:** CSS selectors, one per line, for chat widgets, promotion bars and other changing content.

### Image problems

Every picture the page shows is judged on any screen size, also when the design is only a screenshot. Each problem is listed with a picture of it.

| Result | Means | Priority |
|---|---|---|
| Image did not load | Broken or missing file | Must fix |
| Image is missing or somewhere else / Picture looks different | In the design, not on the page (a picture that only moved is found) | Must fix |
| Pixelated image | The file is enlarged more than 1.15 times | Must fix |
| Stretched image | Its shape differs from the file by more than 5% | Must fix |
| Alt text is missing (Picture check only) | The image has no `alt`, or it is all that a link or button holds and has no words. Images hidden from screen readers are left out | Should fix |
| Alt text is empty (Image vs site only) | `alt=""`, which is right for decoration. Listed for you to decide; it does not change the result | Minor |
| Image bigger / smaller than in the design | Its area differs by more than 20% | Must fix |
| Soft on high-resolution screens | Sharp enough only on ordinary screens | Should fix |
| Oversized image file | Far more pixels than a high-resolution screen needs, or over 1 MB | Should fix |

SVG drawings stay sharp at any size and are not judged for pixels. Background pictures are judged when sized `cover` or `contain`.

### Viewport files

Every export folder says which design belongs to which viewport:

```json
{ "pages": [ { "page": "Homepage", "address": "https://…",
    "desktop": [ { "frame": "…", "width": 1440, "checkedOn": "Desktop 1440 × 900, Chrome",
                   "data": ["layers.json", "content.json", "components.json", …], "image": "design.png" } ],
    "tablet": [],
    "mobile": [ { "frame": "…", "width": 320, "data": ["Added/Mobile/…/layers.json", …] } ] } ] }
```

`components.json` and `layers.json` start with their `viewport` (device, width, height). Exports made earlier get these files when the app starts.

### What the Figma export is checked for

Every result and report ends with these three lists.

| List | Contains |
|---|---|
| **On the site, not in Figma** | Colours, gradients, shadows, blurs, fonts, text, images or icons, hover effects and animations that the page has and the design does not. Highlighted in purple and marked E1, E2… on the report's picture. They do not change the result |
| **Figma checklist** | Every colour, gradient, shadow, blur, font, component and prototype link in the export, marked **Matches**, **Differs**, **Not found** or **Not compared**, with the reason |
| **Hover and animation** | Each element that changes under the mouse, how, and how fast; and every CSS or script animation |

### Hover, active (pressed), focus and animation

**How each state is produced**

| State | How | Browsers |
|---|---|---|
| Hover | The mouse is moved over the element | All desktop browsers; touch screens have no hover |
| Active (pressed) | Switched on through Chrome's developer tools | Chrome, including Android |
| Focus | Switched on the same way, as keyboard focus | Chrome, including Android |

These states involve no clicking, and switching one on sends the page no events. States that a site builds with script instead of CSS (`:hover`, `:active`, `:focus-visible`) show for hover only. Buttons, links, fields and elements matching design components are tried; look-alikes once; up to 60 per screen.

**Click actions** (on by default in the app; the **Click actions** button on Pages, or **Check settings**)

- **Windows:** controls such as **Cookie preferences**, **Cookie settings** or **Privacy choices**, and anything marked as opening a dialog, are reported as **Window opened: True** or **False**. False is a Must fix. Pop-ups are allowed to open for the click, then hidden again. The window is closed with Escape or its close button; nothing in it is accepted or declined.
- If one of several alike controls shows nothing (the dot of the slide already on screen), another is tried.

- Clicks controls that open or move things on the page: anything with `aria-expanded` or `aria-haspopup`, accordions (`summary`), tabs, carousel arrows, and buttons such as **Show more**, **Menu** or **Next**. Add others under **Also click these elements**.
- Each click is shown with a picture **before** and **after**, what changed, and the animations and transitions it started. A control that does nothing is reported.
- **Safety:** forms are not sent, links to other pages are not followed, and controls whose words suggest buying, paying, sending, deleting, accepting, downloading or signing in or out are never clicked by the app. While clicking, the browser may not send data (anything but reading) or leave the page; stopped attempts are listed. A control you list yourself is clicked, with the same blocks. A site that changes data on a plain read request cannot be protected, so use a stage site, or turn click actions off.

**Your verdict.** Every hover and click has a picture and two buttons: **✓ Works** and **✕ Not working**. *Works* becomes the expected behaviour. *Not working* is reported in every later check until it changes (then it asks you to review) or you mark it as working.

**What a state is compared with**, in this order:

1. **Figma.** A component variant or state example named `Hover`, `Active`/`Pressed` or `Focus`, or a prototype **On hover** / **While pressing** link. The component sets are read automatically during import (one extra Figma API call); components from a shared library need that library page imported too. Colours, gradient, border (or focus outline), shadow and underline are compared, and the hover speed when Figma gives one.
2. **What you approved.** Where Figma says nothing, check the result once, then click **Approve** on a row or **Approve all as expected**. Later checks of that page and device report any change in a state's colours or effects (`Active (approved)`), in hover speed (±100ms), and in each animation's name, duration, repeats and keyframes.
3. **Neither:** listed as **Not verified**, and under **On the site, not in Figma**.

Approvals are saved in the page folder's `states.json`, kept for desktop, tablet and mobile separately. **View JSON files → Forget approved states** removes them.

The page is opened once more with motion allowed and scrolled, so animations that run while it loads or as content scrolls into view are listed too. Movement drawn on a canvas or in a video is not detected.

**Show browser:** your own pointer over the test window can pull the hover away. The app then tries again, and in Chrome switches the hover on through the developer tools and says so in the notes. For the most faithful run, leave **Show browser** off.

**Limits of these checks**

- Gradients are compared by their colours, not by angle or stop positions.
- Gradients and shadows on vector artwork and icons are compared only in the screenshot.
- Shadows and blurs are compared only on a screen with a design of the same width.

### Component tests

**On a page of your site (no Storybook needed):** open **Components** and choose the page. The components in your export are listed separately for **Desktop**, **Tablet / iPad** and **Mobile**. **Viewports to run** shows the frame and device used for each; untick any you do not want. Enter the page address and click **Check components on … viewports**.

- Each viewport runs on its own device at its design's width, and is compared with **that viewport's Figma data only**.
- Fonts, colours, gradients, shadows, borders and corners are checked, and animations listed. Hover is tested on desktop; phones and tablets have none.
- A viewport needs its Figma frame and image. A screenshot has no component data.

**One component at a time:** compare each component and state with its own Figma frame, at that frame's size.

1. **Export** a Figma page or file that holds the component frames. Name them by component and state, for example `Button/Primary`, `Button/Primary/Hover`, `Checkout/Empty`. A Figma component set is split into one frame per variant.
2. **Add pictures:** under **Components**, choose the library, click **Design pictures** and select all the PNG exports at once. Each is matched to a frame by file name (`Button_Primary_Hover.png`, or a name that fits only one frame).
3. Close the panel, choose **In Storybook**, enter your Storybook address and click **Find stories**.
4. Check the matches, pick browsers, and run.

| Frame name | Matched to |
|---|---|
| `Button/Primary` | Story `Primary` of `…/Button` |
| `Button/Primary/Disabled` | Story `PrimaryDisabled`, if it exists |
| `Button/Primary/Hover` | Story `Primary`, hovered by the browser. Also `Focus`, `Pressed` or `Active` |
| `Button/Primary/Dark` | The same story with `globals=theme:dark` |
| `Checkout/Empty` | Story `Default` of `…/Empty` |

A name that fits several stories, or none, is left for you to choose.

- **Framing:** if the frame is larger than the component, the component is centred in it, so use equal padding on opposite sides. A component with `width: 100%` takes the frame's width.
- **Background:** the frame's background should match the Storybook background.
- **Without Storybook:** choose **On separate pages** and give each frame a page address and a CSS selector.
- **Result:** **Standard** allows 1% of pixels to differ and **Strict** 0.1%. Wrong wording or images, or more than 5% of pixels, fails. Fonts, colours, borders, sizes and positions are also compared with the frame's layers.

Real Figma exports draw text a little differently from browsers, so expect to review some text-heavy components.

For CI:

```sh
npm run components -- "exports/Library" http://localhost:6006 --browsers Chrome,Safari,Firefox
```

It checks every frame that has a picture, writes `results/component-report.pdf`, and exits with 1 if a component fails or matches no story.

### Devices and browsers

Install all three browser engines once:

```sh
npx playwright install chromium firefox webkit
```

| Group | Screens (width × height) | Browsers |
|---|---|---|
| Desktop | 1280×720, 1366×768, 1440×900, 1536×864, 1920×1080, 2560×1440 | Chrome, Safari, Firefox |
| Tablet | iPad Mini 768×1024, iPad 810×1080, iPad Pro 11 834×1194, iPad Pro 12.9 1024×1366, iPad landscape 1080×810, iPad Pro 11 landscape 1194×834 | Safari |
| Tablet | Galaxy Tab 712×1138 | Chrome |
| iPhone | SE 375×667, 14 390×664, 15 393×659, 17 402×681, 17 Pro Max 440×763 | Safari |
| Android phone | Galaxy S9+ 320×658, Galaxy S24 360×780, Pixel 7 412×839, Pixel 9 Pro 427×876, Pixel 8 Pro 448×921 | Chrome |

Sizes are the space a page gets, so phones are shorter than their screens.

**Choosing screens**

Under **Devices**, keep **The devices my designs are for**, or pick **Screens and browsers I choose** to run every selected page on your own set:

- Click a card (its name or size) to select that screen. Click a browser button to add or remove one browser.
- Quick choices: **All desktops**, **All tablets**, **All phones**, **All devices** and **Clear**. One page takes up to 60 screens.
- **Add your own screen size:** enter width, height and kind. It is remembered in this browser.

Screenshots are saved in the export folder under `Screenshots/`, frames added by link under `Added/`. Both are kept when you import from Figma again.

With **Show browser** on (the default in the app), each browser opens on your computer, scrolls the page and closes, one at a time. Turn it off to run in the background, two at a time. Pixel counts can differ slightly with visible windows.

A run of one screen opens its result directly; more show one card per screen, grouped by page, plus a report (view or PDF).

**Download all (grouped ZIP)** gives:

```
summary.csv                 one line per screen
overall-report.pdf / .html
Designs/                    the design pictures used
<Page>/Tablet/iPad - Safari/    site.png, differences.png, report.html, values.csv
<Page>/iPhone/…
```

**A full comparison needs a design of the screen's width.** The app takes a design of that width; if there is none, the nearest Figma frame for that kind of device (a tablet falls back to desktop, a phone to tablet). 

| Design width compared with the screen | What is checked |
|---|---|
| Figma frame within 8px | Everything you selected |
| Screenshot within 8px, no Figma frame | Visual match and page health only (a screenshot has no values to compare) |
| Neither | Wording, font family and weight, text colour, hover and page health only |

**Page health** applies to every screen: sideways scrolling, broken images and script errors. **Only in this browser** lists differences that other browsers on the same screen do not show.

**These are emulated screens, not real devices.** Safari is Playwright's WebKit engine and phones are device profiles in WebKit or Chromium. They find most layout and rendering faults, but not those that depend on real iOS or Android hardware: the on-screen keyboard, browser toolbars, gestures, device fonts and performance. Before a release, confirm on real devices, for example with a cloud device service such as BrowserStack.

### 5. Report

| Priority | Contains |
|---|---|
| **Must fix** | Missing or changed text; missing, broken or different images; in a strict check, fonts and colours |
| **Should fix** | Font, colour, corner and border differences; text on the site that is not in the design |
| **Minor** | Spacing, alignment and size |

The same style difference in many places is listed once. Spacing is reported only where it changes, not for every item that moves with it. Pictures are compared by the part actually visible.

| Verdict | Rule |
|---|---|
| Ready to release | Nothing found |
| Review before release | Only should-fix or minor findings, or more than 5% of pixels differ |
| Not ready to release | Any must-fix finding |

### Reports

| Button | What you get |
|---|---|
| **View report** | The visual report in a new tab |
| **Download PDF** | The same report, ready to send |
| **Summary image (PNG)** | Verdict, counts, score bars and the top items as one picture |
| **Web page (HTML)** | The report as a single file |
| spreadsheet (CSV) | Every compared value, matching or not, with the Figma and site figure and where it is in the JSON |
| technical data (JSON) | The full result for other tools |

The visual report has, in order: the verdict and counts; a score bar for each area; what to fix first; both pages with numbered markers; a close-up of each must-fix and should-fix difference; and a list of minor ones.

Results are held until the app stops, so save a report you want to keep.

## How matching works, and where it can be wrong

Figma layers and page elements have no shared ID, so they are matched by text and position.

- Text is matched by its words, then by similar words. Heavily rewritten text is reported as missing.
- Boxes, colours and images are matched by where they are, and by where nearby text moved. A large shift can still make a box look missing.
- **Compare like with like.** A design drawn in another state (an open menu, a different slide) or with other content differs from the page even at the same width. How far things moved is reported under Spacing and Alignment.
- A state drawn for a component's original colours is not applied to a copy recoloured in the design.
- Icons and vector shapes are checked by pixels only.
- **Not in Figma** compares values: a colour or shadow used anywhere in the export counts as designed, even in a different place.
- Text with mixed styles in one layer is checked only for what all of it shares.
- Realistic design content matters: placeholder text in Figma shows as a content difference.

## Limits

- Pages that need a login are not supported in the web app.
- Changing content (dates, adverts, live data) shows as differences.
- Results are held in memory until the app stops (the latest 150 screens).
- The app only accepts connections from your own computer.

## Check from a script or CI

```sh
npm run validate -- "exports/Home" https://stage.example.com
npm run validate -- "exports/Website" https://stage.example.com --frame "Pricing"
```

The folder needs its `design.png`. Add `--check design` (or `content`, or a list such as `typography,color,spacing`), `--level strict`, `--hide "#chat"`, or `--keep-popups`. Reports (PDF, summary image, HTML, CSV, JSON) and screenshots go to `results/`. The exit code is 1 if the check finds a must-fix, 2 if it could not run, otherwise 0.

## Pixel targets in code

For repeatable checks in CI, or pages that need clicks or a login, add entries to [targets.ts](targets.ts):

```ts
export const targets: Target[] = [
  { name: 'Home/Desktop', url: '/', reference: 'figma', viewport: { width: 1440, height: 900 } },
];
```

```sh
BASE_URL=http://localhost:3000 npm run compare   # run the targets
npm run report                                   # expected, actual and difference images
npm test                                         # tests for this tool
```

These are separate from comparisons made in the web app.

## Baseline targets

- The first local run saves a screenshot in `references/baselines/<os>/` and compares against it from then on. **Look at it before you commit it.**
- After an intended change, run `npm run baselines:update` with the same `BASE_URL`, review the images, and commit them.

## Reviewing differences, in the app and on GitHub

Figma is the baseline. When a screen differs from its design, a person decides what that means, as in Percy or Chromatic:

- **In the app**, open a result and use **Review against Figma**: **Approve** accepts the differences (for example a known gap that is planned), **Reject** says they must be fixed. A note is optional, and **Undo** removes the decision. An approved screen counts as ready in Results and in the page list.
- The decision is saved in `references/approvals.json`, with the page address and a copy of its design in `references/designs/<export>/`. **Commit both.** `exports/` stays out of git.
- An approval covers the kinds of difference that were looked at (amounts are ignored, so a pixel more is the same). If a *new* kind of difference appears the screen goes back to review, and if some are fixed the approval still holds.

**On pull requests**, `.github/workflows/visual-review.yml` runs `npm run review -- check --base-url <preview address>` for every reviewed screen. Set the repository variable `BASE_URL` to the address of the preview. The check fails, and a comment lists the screens, when a screen differs and was not approved, was rejected, or has new differences. To decide there, comment `/approve` or `/reject` (or `/approve Homepage|desktop` for one screen). Only owners, members and collaborators are heard; the decision is committed to the branch and the check runs again. Make `Visual review` a required check in branch protection to stop a merge until every difference is decided.

The same commands work locally: `npm run review -- check|approve|reject --base-url <address> [--screen "Page|device"]`. A screen that has never been approved or rejected in the app is not checked by CI.

### Approving and rejecting the pull request itself

The check can also decide the pull request:

- **In the app**, open **GitHub pull requests** in the side menu. Four steps follow each other:
  1. **Connect GitHub.** Press **Connect GitHub**, copy the code, and enter it on GitHub. The page goes on by itself. This needs the [GitHub CLI](https://cli.github.com) installed; the account `gh` uses in your terminal is not used or changed. Without it, use a token (fine-grained with *Pull requests: read and write*, or a classic token with the `repo` scope). Then choose the repository; the last one is remembered. The list starts with the open pull requests of your repositories, each with the address it runs at, or its GitHub link when it gives none. Choose one to open its repository and that pull request together; you can also search by title, number or address.
  2. **Latest pull request.** The newest open pull request is opened, with the components its files belong to (folders named `components`, `blocks`, `sections`, `widgets` or `stories`, and `*.stories.*` files) and the address it runs at. That is read from its deployments, checks, description and comments, and filled in under step 4; a `Test URLs: Before / After` description uses the *After* address. Addresses of another version, such as `main` or production, are listed but never chosen for you. Choose another from the list, or press **Get the latest**.
  3. **Connect Figma.** Sign in if you have not, and import the page or library that holds the component. Each pull request starts without a design: ones imported earlier are not chosen for you. Components of the same name are matched (`HeroBanner` in code is `Hero Banner` in Figma). Press **Clear design** to start again with another; the cleared one stays under **Stored data**.
  4. **Validate the components against Figma.** Only the components of the pull request are compared, on the page at the preview address, or on their own in Storybook. Nothing of a chosen component on the page is reported as *Component not found*, never as a match. If shared styles changed too, **Check every saved page** checks every page that has a design and a saved address, keeping its path.

  The result says whether the pull request should be approved. **Approve pull request** or **Request changes** posts a review with the summary, for the commit that was read. Nothing is posted until you press one.
- **In GitHub Actions**, `visual-review.yml` does the same on every pull request: success approves it, a failed check requests changes. Turn on *Settings → Actions → General → Allow GitHub Actions to create and approve pull requests*, or the review cannot be posted.
- GitHub does not let anyone approve their own pull request, so the account behind the token must be someone else. The sign-in is held until the app stops, or kept in the macOS Keychain if you leave that ticked; it is only sent to GitHub. You can also start the app with `GITHUB_TOKEN` and `GITHUB_REPOSITORY` set.

## Running in Docker

```sh
docker compose up --build        # then open http://127.0.0.1:4400
# or
docker build -t visual-compare .
docker run --rm --init --ipc=host -p 127.0.0.1:4400:4400 -v "$PWD/exports:/app/exports" -v "$PWD/references:/app/references" visual-compare
```

The image holds the app and the test browsers. Your Figma exports (`exports/`) and decisions (`references/`) are mounted from this folder, so they stay on your computer and are not in the image. The app has no sign-in, so publish it on `127.0.0.1` only, as above, and keep the port at 4400 (the app refuses a different host or port). `FIGMA_TOKEN`, `GITHUB_TOKEN` and `GITHUB_REPOSITORY` can be passed with `-e`. The macOS Keychain is not available inside a container, so tokens last until it stops. A site on your computer is `http://host.docker.internal:<port>` from inside the container (add `--add-host=host.docker.internal:host-gateway` on Linux).

## Figma targets

References live in `references/figma/<name>.png`. Add a PNG there by hand (exported at 1x), or download them:

```sh
FIGMA_TOKEN=... FIGMA_FILE_KEY=... npm run figma:export
```

- Targets with a `figmaUrl` are fetched by that link. For the others, set `FIGMA_FILE_KEY` and name each Figma frame or component exactly like the target, for example `Home/Desktop`.
- The export searches the top-level layers of each page and two levels of nesting inside them.
- The frame must be the same size as the capture: the viewport, or for `selector` targets, the element.
- Nothing is written if any frame is missing, duplicated or the wrong size.

Figma and browsers draw text and edges differently, so expect small differences. Review them, then set `maxDiffRatio` on targets that differ only by rendering.

## Target options

| Option | Purpose |
|---|---|
| `name`, `url`, `reference`, `viewport` | Required |
| `figmaUrl` | Frame link, for importing the design |
| `fullPage` | Capture the whole scrollable page |
| `selector` | Capture one element |
| `theme` | `light` (default) or `dark` colour scheme |
| `waitFor` | Element that must be visible before capture |
| `before` | Run before loading: mock requests, set cookies |
| `steps` | Run after loading: click, hover, type |
| `mask` | Hide changing content from the comparison |
| `time` | Freeze the page clock |
| `fonts` | Fonts that must load |
| `maxDiffRatio` | Allowed difference for a Figma target |

For a multi-step journey, add one target per state you want to check, each with its own `steps`.

## Keeping results stable

The tool pins the browser version, viewport, scale, locale (`en-US`), timezone (UTC), colour scheme and reduced motion. It disables animations, waits for fonts and images, fails on an HTTP error status, and does not retry.

Your data is the part it cannot control. Use a test environment with fixed data, mock requests in `before`, or `mask` whatever changes. A mask only works if the element keeps the same size and position.

Tolerances are at the bottom of [targets.ts](targets.ts). Loose values hide real changes.

## CI

`.github/workflows/visual.yml` runs on pull requests and uploads the report. Set the repository variable `BASE_URL`, or add steps that start your app.

Baselines differ between operating systems. For CI, run the **Update visual baselines** workflow, download the `linux-baselines` artifact into `references/baselines/linux/`, and commit it. A missing baseline fails CI.

## Files

```
ui/                    Web app screens (plain HTML, CSS and JavaScript)
server/                Web app server and export folders
lib/                   Figma API, screenshots, checks
figma-plugin/          Plugin used when the Figma API limit is reached
exports/               One folder per Figma export (created on first use)
targets.ts             Command-line targets and difference limits
references/            Command-line design images and approved screenshots
tests/visual.spec.ts   Command-line comparisons
tests/*.spec.ts        Other specs test the tool (npm test)
scripts/               Command-line check and Figma export
```

## Exporting a whole Figma file, split per page

Paste the link of the file itself (no `node-id`) to export everything:

- `Shop/library.json` – every named style, component and component set Figma lists for the file.
- `Shop/coverage.json` – pages and frames exported, hidden frames and other layers skipped, images saved, shared-library component sets read, and warnings. If something is missing, it is said here.
- `Shop/<Page>/page.json` – one page: its frames, the named styles it really uses, its components (with states), fonts and colours.
- Each frame keeps its own `design.json`, `styles.json` (only the styles that frame uses), `components.json` and `variants.json`.

Component states from shared libraries need API access to the library file; when that is not possible, they are listed as warnings and can be added later (earlier states are kept).

### Whole file without the API (plugin)

In the plugin window, "Export every page of this file" makes one download per page (pages with more than 25 frames are split). Each file has its page name, the file's named styles and components, and what that page left out (hidden frames, other layers). Add every file in Visual Compare; each page becomes its own export with `library.json`, `coverage.json` and per-frame JSON.

## Image vs site

To check a site against an image alone, with no Figma token, JSON or CSS: open **Picture check**, choose **Image vs site**, upload the image (PNG, JPG or WebP; up to 6, one for each screen width), type the **Prod URL**, choose what to check and the devices, then **Compare with image**. The image is always the source and the page is held to it.

The result starts with **At a glance**: the page's sections from top to bottom, each *Needs fixing*, *Small differences* or *Matches*, the findings to look at first, and what most likely has one cause (a font, an indent). Each comment is measured by looking for the site's own words and pictures in the image, so words that only the site has are named; words that only the image has are pointed at, never read. The report and its summary image start the same way, followed by each section side by side and every differing area.

Above the two pictures of **Side by side**, a slider goes from the major issues to the small ones: each step marks one more issue on both pictures (red for major, amber for small), goes to it and says what it is.

Every check (Image vs site, Stage vs Prod and Figma) has an **Alt text** list, in the result and in the reports: images with no alt text, with empty alt text, and with their alt text. Against Figma it is for information and does not change the result.

| Check | What it finds |
|---|---|
| Images on the site | Images that do not load, are pixelated, stretched or oversized, or have no alt text |
| Background colours | Backgrounds and plain areas that look different |
| Position | Content that sits higher or lower than in the image |
| Missing and added parts | What only the image or only the site has |
| Page health | Broken images, script errors, sideways scrolling |
| Visual match | Text, icons and photos that look different |

Each difference is named, in the result and in the report: **Spacing**, **Alignment**, **Line height**, **Font size**, **Font**, **Font or wording**, **Line break or wording**, **Text colour**, **Background colour**, **Image**, **Icon, border or shape**, **Missing on the site**, **Extra on the site**, **Text smoothing only**, or **Compare by eye** where text stands on a picture and nothing can be measured. The page says which text or image stands there, and the same piece is looked for in your image, so the message says for example how many pixels it sits further left. Expected values are never read from the image; when measuring cannot tell two causes apart, the message names both.

An image does not hold words, fonts or hover, so they are not offered here: use **Stage vs Prod** or a page with a Figma design.

An image can only be laid over a screen of its own width, so chosen screens of another width are named and left out. With no screen chosen, each image is checked at its own width. For an image saved at 2x, type half of its width.

## Stage vs Prod

For two live pages, without a Figma token or JSON: open **Picture check**, choose **Stage vs Prod**, give the **Stage URL** (localhost works) and the **Prod URL**, choose what to check and the devices and browsers, then **Compare**. Both pages are first loaded completely (lazy images, content that arrives on scroll, fonts and requests), with banners and hidden areas handled the same way. Prod is then the reference: its wording, images, fonts, colours, spacing, alignment, hover, focus and animations, page health and look are checked on Stage. A site that refuses a browser without a window is opened in one.

## Design values come from Figma only

**Getting a design:** paste a Figma link and access token, and the app saves the JSON and downloads each frame's image (up to 20 per export; one extra API request). Or upload the plugin's JSON file, which has no API limit. Then give the site URL and validate.

Every colour, font, size and spacing is read from the Figma JSON (the plugin file or the API reply) and compared with the live page. A PNG is never read for values: it is only the reference picture for the visual match, the slider and the differences. The app no longer turns a screenshot into a design. A page made that way by an older version is marked as estimated and its guessed values are not compared; import the Figma JSON for that page instead.

## Signing in and choosing pages

Figma connection → sign in with a personal access token (never your password). "Keep me signed in" stores it in the macOS Keychain, not in a file. "Show pages" lists a file's pages and frames with one request and keeps the list in `exports/.figma/`; tick pages to export and store each one. The Figma API limit of your seat still applies.
