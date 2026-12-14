import { defineConfig } from "astro/config";

// Static site: all data is pre-computed JSON in data/ at build time.
// No server, no runtime calls to CoinGecko are required to view the dashboard.
export default defineConfig({
  site: "https://calonrajaofficial.github.io",
  base: "/superteam-long-tail",
});
