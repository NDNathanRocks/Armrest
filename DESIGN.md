# Design

"Lamplight": a well-made remote in a dark room with one warm lamp. The values live in one place,
[shared/design/tokens.json](shared/design/tokens.json); `python scripts/export_tokens.py` writes them to the phone, the
extension, the PC window, the TV overlay and the legal pages, and refuses colour pairs that are hard to read.

## Colour
- The room is deep green (`canvas`, `surface`, `well`), text is warm paper (`fg`, `fg-2`, `muted`).
- **The lamp's yellow (`accent`) marks the one thing to press** (play, send, the mic) and what is live. Nothing else.
- `good`, `warn`, `bad` say how things are, always with words, never by colour alone.
- Light, and six tints, use the same roles. Each tint is mixed from four colours.

## Type
Familjen Grotesk everywhere (OFL, shipped with the app). Sizes `xs` 12 to `4xl` 48. Clocks and percentages use tabular figures.
On the TV, notes over the picture are quiet: 22 px labels, 26 px text, 21 px captions at 1080p. The pairing card keeps 32, 36 and 30 px: it is read from the sofa.

## Space, shape, depth
- 4 px steps. Radii grow with the object: `sm` 8, `key` 14, `bed` 18, `card` 22, `sheet` 28.
- Three heights: a **key** stands proud and goes down under the finger, a **card** rests, a **sheet or toast** floats.
  Grooves (`well`) are cut in: slider tracks, text fields, the bed under a set of choices. Everything is lit from above.

## Parts
| Part | Where | Rule |
|---|---|---|
| `keycap`, `keycap-lit` | `components.css` | Every button. One lit key per group |
| `Track` | phone | Every slider bar: swells under the finger, clipped and moved, never resized |
| `Sheet` | phone | Settings, Invite, Activity, pickers. Drag down, Escape or scrim closes; focus stays inside |
| `AskFirst` | phone, extension | Anything hard to undo asks in place, never in a browser pop-up |
| `Toasts` | phone | One line, what happened. Errors stay longer |
| `VoiceMeter` | phone | Shows the real microphone level, so a dead mic looks dead |

## Motion
| Token | Use |
|---|---|
| `press` 40 ms, `quick` 160 ms with `ease-key` | A key goes down at once and springs back |
| `quick` with `ease-out` | Tabs, choices, toggles |
| `move` 260 ms with `ease-out` | Lists: added, removed, reordered |
| `sheet` 340 ms with `ease-sheet` | Sheets; a flick keeps its own speed |
| `lamp` 1200 ms | **The signature moment:** the lamp comes up when the TV connects and dims when the film starts |

Only transform, opacity and clip-path move. Everything can be interrupted. With reduced motion, things fade in place.

## States every screen has
| | Waiting | Empty | Went wrong | Worked | Offline |
|---|---|---|---|---|---|
| Remote | "Connecting…" | "Nothing playing", and what to say | toast with the reason | toast, the lamp | card says "Last seen playing", keys dim, typing still works |
| Browse | the last list, then the new one | "No web pages are open on the TV", and what saved pages are for | toast with the reason | the tab or page appears in the list | last list, disabled |
| Keys | - | "add your own" place | toast with the reason | key press feedback | disabled |
| Settings | - | - | toast with the reason | the switch moves when the TV agrees | TV settings disabled, phone settings still work |
| Invite | "Getting a code…" | - | why no code can be given | "Sam has the remote" | says the code comes back with the connection |
| PC window | "Checking this PC…" | "No phones paired yet" | what failed and "Try again" | note in place | Status page says what still works |
