# Pi extensions

- pi-goal 0.1.7 from Michaelliv/pi-goal. Yi adapts the entry point for headless use, creates goals without a budget, and gives each session its own state.
- pi-tasks 0.3.3 from nczz/pi-tasks. Yi bundles the published JavaScript with a local TypeScript declaration.

The upstream MIT licenses are included beside the respective files.

Yi's changes to pi-tasks: evidence and decision numbers continue from the saved task instead of an in-memory counter, and replay repairs logs in which a resumed run reused a number. Keep both when updating the vendored copy.

Both run on pi-durable through `ExtensionHost` in `../durable.ts`, which implements only the parts of the Pi extension API they use. Check it when updating either copy.
