import { Component } from "react";

/** Catches a render error anywhere below it, so one bad piece of data shows a
 * plain message and a way out instead of a blank page. */
export default class ErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error, info) {
    console.error("LifeLens hit an error while drawing the screen.", error, info?.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="app">
        <section className="notice" role="alert">
          <h2>Something went wrong on this screen</h2>
          <p>Your saved chats are safe. Reloading usually fixes it.</p>
          <div className="actions">
            <button type="button" className="btn primary" onClick={() => window.location.reload()}>Reload</button>
          </div>
        </section>
      </div>
    );
  }
}
