// Single owner of the "leave page" warning for shift closing.
let guarded = false;
let inFlight = false;
function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = ""; }

export function guardClosing() {
  inFlight = true;
  if (!guarded) window.addEventListener("beforeunload", warn);
  guarded = true;
}
// The request ended without a known outcome: keep warning, but allow automatic sign-out.
export function closingUnresolved() { inFlight = false; }
export function releaseClosing() {
  inFlight = false;
  if (guarded) window.removeEventListener("beforeunload", warn);
  guarded = false;
}
export const closingInFlight = () => inFlight;
// Navigation started by the application itself never shows the browser warning.
export function leave(url: string) {
  releaseClosing();
  window.location.replace(url);
}
