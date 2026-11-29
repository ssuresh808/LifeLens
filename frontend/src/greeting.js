/** The line at the top of each tab, by the visitor's own clock. */
export function greeting(tab, hour = new Date().getHours()) {
  const kicker = hour < 5 ? "Up late" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  if (tab === "cook") {
    const title = hour < 5 ? "Midnight snack?" : hour < 11 ? "What's for breakfast?"
      : hour < 16 ? "What's for lunch?" : "What are we cooking tonight?";
    return { kicker, title };
  }
  if (tab === "scan") return { kicker, title: "Show me anything." };
  return { kicker, title: "What's on your mind?" };
}
