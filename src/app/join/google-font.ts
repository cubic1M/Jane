import { Google_Sans } from "next/font/google";

// The face Google's branding rules name for its sign-in button: Google Sans Medium. Fetched when
// Jane is built and served from Jane, so a visitor's browser asks Google for nothing.
export const googleButtonFont = Google_Sans({
  weight: "500",
  subsets: ["latin"],
  display: "swap",
  fallback: ["Roboto", "arial", "sans-serif"],
  adjustFontFallback: false,
});
