# Editor comparison

Reviewed public interfaces and source on 2026-11-28. The comparison is about useful interactions for an annual personal board.

| Editor | Reviewed workflow | License and scope |
| --- | --- | --- |
| [OpenTierBoy](https://github.com/infinia-yzl/opentierboy) | [Live site](https://opentierboy.com/) organizes ready-made asset sets into a ranking editor. Repository documents bring-your-own images and PNG output. Its package uses a React drag-and-drop library with accessibility features. | AGPL-3.0. Strong editor and templates, with a React stack. Referenced the interaction; no application code or game artwork reused. |
| [SuperFola TierListMaker](https://github.com/SuperFola/TierListMaker) | [Live table](https://superfola.github.io/TierListMaker/) exposes row controls, image upload and an image-export action. Its source combines same-row ordering and cross-tier drops, but clicking an item deletes it. | MIT. Useful low-friction upload and cross-tier movement. GameTierList uses an explicit edit menu to avoid accidental deletion. |
| [silverweed/tiers](https://github.com/silverweed/tiers) | [Live editor](https://silverweed.github.io/tiers/) puts editable title, clipboard images, JSON import/export and row controls on one screen. Backups embed the original image data and can grow quickly. | WTFPL. Portable backup principle applied with bounded portrait compression. |
| [LibreTier](https://github.com/hululsofthq/LibreTier) | [Live gallery](https://libretier.vercel.app/) separates opening, creating and importing boards. Its source and docs describe responsive editing, compressed cover art, PNG, portable JSON, undo and keyboard controls. | MIT. Broader Next.js/PWA design provided a reference for annual navigation, undo and cover portability. |

GameTierList retains the fixed Chinese labels, artwork lookup and local Flask operation. It adopts [SortableJS](https://github.com/SortableJS/Sortable) with its MIT notice, plus native keyboard and tap controls. Export uses a source-provider proxy and local image snapshots. Separately composed PNGs preserve rows and avoid capturing the editor. Provider states report timeouts, no matches, configuration and failed covers individually. The comparison did not establish comprehensive mobile or assistive-technology support for the reference editors.

GitHub reported recent 2026 activity for OpenTierBoy, tiers, LibreTier and SortableJS. TierListMaker showed its last public push in 2024, so it served as a small interaction reference.
