import { useSyncExternalStore } from "react";

const mobileQuery = "(max-width: 767px)";

export function isMobileViewport() {
  return window.matchMedia(mobileQuery).matches;
}

function subscribe(onChange: () => void) {
  const media = window.matchMedia(mobileQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export default function useMobileViewport() {
  return useSyncExternalStore(subscribe, isMobileViewport);
}
