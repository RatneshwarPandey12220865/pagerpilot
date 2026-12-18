import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: {
          950: "#0a0c0f",
          900: "#101318",
          850: "#151a20",
          800: "#1b2129",
          700: "#27303b",
          600: "#3a4552",
          500: "#5b6876",
          400: "#8794a3",
          300: "#b4bfcb",
          200: "#d7dee6",
          100: "#eef2f6",
        },
        signal: { 300: "#ffd27a", 400: "#ffbf47", 500: "#f5a524", 600: "#d68910" },
      },
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "monospace"],
      },
    },
  },
  plugins: [],
};

export default config;
