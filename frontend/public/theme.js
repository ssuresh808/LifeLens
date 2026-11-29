// Runs before the first paint, so the page never flashes the wrong theme.
// Kept outside the bundle because the content policy allows no inline script.
(function () {
  var theme = "auto";
  try {
    theme = (JSON.parse(localStorage.getItem("lifelens.settings.v1")) || {}).theme || "auto";
  } catch (e) { /* no storage: follow the device */ }
  var dark = theme === "dark" || (theme !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
