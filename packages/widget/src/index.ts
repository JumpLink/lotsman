/**
 * `@lotsman/widget` — the chat surface, as a widget a host embeds.
 *
 * Layer 3, above `@lotsman/core` and below any application: `LotsmanChat` is one conversation — the
 * transcript, the composer with its model and mode controls, the tool and thought cards, the
 * approval dialog, the failure notices, the login — and nothing around one. The host brings the
 * window, the session list, the menu and the preferences; see
 * [ADR 0001](../../../docs/adr/0001-lotsman-as-an-embeddable-widget.md) for where that line runs and
 * `app/src/frontends/gui/window.ts` for the first consumer on the other side of it.
 *
 * **This package knows a toolkit and no decisions.** GTK 4 and libadwaita are imported here, which
 * is exactly what `@lotsman/core` may not do; in return every question a widget in here answers is
 * answered one layer down. A rule added to this package that is not about drawing belongs in core.
 *
 * **One door, and it is this file** — the same rule as `@lotsman/core`'s barrel: `package.json`
 * exports `.` plus a few deliberate reach-ins, so what a host may construct is a decision made here
 * rather than whatever a consumer could resolve. The exceptions exist for measurements, not for
 * hosts, and each is one file with no widget in its import graph:
 *
 * - `@lotsman/widget/tool-line` — `tool-line.ts` has no runtime imports (one `import type` from core,
 *   erased before it runs), so lotsman's unit test for it and for the host presenter's fallback
 *   runs on **Node** as well as GJS. Reaching it through this barrel would pull `Adw` in and the
 *   Node half of the dual run would be gone, which is the split `AGENTS.md` calls the entire point.
 * - `@lotsman/widget/media-refs` and `@lotsman/widget/media-zoom` — which media a row names, and the
 *   viewer's zoom arithmetic; no runtime imports, tested on Node and GJS for the same reason.
 * - `@lotsman/widget/permission-dialog` — `app/tests/probes/permission-focus.ts` measures where GTK
 *   puts the keyboard focus **on this very widget**, which a look-alike built from `Adw.AlertDialog`
 *   cannot answer (the probe's own header records the time the two disagreed). A host has no use for
 *   the dialog on its own: `LotsmanChat` raises it, and a host's say over it is `gate`.
 */

// Importing the package binds its texts; a host with the catalogues in a folder of its own names it once.
export { initWidgetI18n } from './i18n.ts';

// The short way for a host: the chat with the agents, the limits and the first page done.
export { EmbeddedChat, type EmbeddedChatOptions } from './embedded-chat.ts';
export { FirstRun, type FirstRunOptions } from './first-run.ts';
export {
  LotsmanChat,
  type HostGateAnswer,
  type LotsmanChatOptions,
  type OwnFolderHost,
  type QuestionElsewhere,
  type WaitingQuestion,
} from './chat.ts';
// The no-agent page is the host's (ADR 0001); it offers the same adapter install the new chat card does.
export { AdapterDialog, type AdapterDialogHooks, type UpdateHooks } from './adapter-dialog.ts';
// Priel's composer bar is optional at runtime: the host loads libpriel once and hands it over.
export { loadPriel, usePriel, prielInUse, keyboardInsetFor } from './message-bar.ts';
export type { KeyboardInset, KeyboardInsetTargets } from './keyboard-inset.ts';
export type { ChatFace, TalkViewOptions } from './talk-face.ts';
// The host's say over how its own tool calls are drawn, and what it is handed to decide.
export type { ToolPresentation, ToolPresenter } from './tool-line.ts';
export type { ScrollerFactory, TextGuard, TranscriptScroller } from './transcript-view.ts';
// The transcript draws these under a row itself; a host may open the same viewer for its own media.
export { buildMediaStrip, openMedia, presentMediaViewer } from './media-preview.ts';
export type { MediaKind, MediaRef } from './media-refs.ts';
export { scrollArea, type ScrollAreaFactory, type ScrollAreaOptions } from './scroll-area.ts';
export type { HostItem, McpCall, ToolCallView } from '@lotsman/core';
// The policy-side helpers a host may want next to `modelPolicy` and `allowCustomProviders`.
export { providerOffered, type ModelPolicy } from '@lotsman/core';
// The shape of the speech engine `LotsmanChatOptions.speech` takes. Types only, and deliberately so:
// a host passes its own engine — a browser's `speechSynthesis`, `@gjsify/speech-synthesis`, a fake in
// a test — and neither this package nor core imports any of them.
export type {
  SpeechEngine,
  SpeechSynthesisLike,
  SpeechUtteranceLike,
  VoiceAvailability,
  VoiceProgress,
  VoiceSetup,
} from '@lotsman/core';
// The ports push to talk takes (`LotsmanChatOptions.dictation`): types only, the engine is the host's.
export type {
  PcmAudio,
  RecognitionAvailability,
  Recorder,
  SpeechPhrase,
  TranscribeOptions,
  TranscribeResult,
  Transcriber,
} from '@lotsman/core';
// What a host is handed when it confirms a tool itself, and what it may say about tools up front.
export type {
  AlwaysAllowScope,
  HostToolMatch,
  HostToolPolicy,
  PermissionQuestion,
  PermissionView,
} from '@lotsman/core';

// ── The two pages a host may mount on its own ───────────────────────────────────────────────────
// `LotsmanChat` shows both by itself — the onboarding offer on a new chat (`providerOnboarding`), the
// settings through `providerSettingsPage()`. A host with its own preferences dialog and its own
// welcome screen wants them *outside* the chat widget, and these are the same pages lotsman builds for
// itself: the `create…` function owns the wiring, so a host's copy reads the same provider file,
// starts the same private server and honours the same `modelPolicy`.
export {
  ProviderSettingsPage,
  createProviderSettingsPage,
  type ProviderSettingsHooks,
  type ProviderSettingsPageOptions,
} from './provider-settings.ts';
// The page behind `LotsmanChat.sessionInfoPage()`, for a host that has the servers but no chat.
// The agent's own login (ADR 0031) from a host's own settings.
export { SignInDialog, type SignInDialogHooks } from './sign-in-dialog.ts';
export { AskCards, buildAskCard, type AskEnd } from './ask-card.ts';
// A session of another device, read only, with the same question cards (ADR 0034).
export { LotsmanReader, type ReaderCard } from './reader.ts';
export { SessionInfoPage } from './session-info-view.ts';
export { OnboardingPage, createOnboardingPage, type OnboardingHandlers } from './onboarding-page.ts';
// What the onboarding page is decided from, and what the probe that answers it costs: a private
// login server, once, which is why `probeConnections` is the host's call to make and not the page's.
export {
  probeConnections,
  type ConnectionFacts,
  type OnboardingInput,
  type OnboardingView,
} from '@lotsman/core';

// The stylesheet is installed by `LotsmanChat` itself; only the class-name map is public, for a host
// that styles its own widgets next to the chat (lotsman's app reuses `calm`).
export { CSS } from './css.ts';
// The card of a yes-or-no question, for one the host asks itself (`QuestionElsewhere.card`).
export { buildConfirmationCard } from './confirmation-card.ts';
export { releaseSoon, releaseWidgets } from './release.ts';
export type { McpDefaultsKeeper, NewChatDeviceLabel, StartFolderKeeper } from './new-chat-card.ts';
export { OwnFolderGroup } from './own-folder-group.ts';
