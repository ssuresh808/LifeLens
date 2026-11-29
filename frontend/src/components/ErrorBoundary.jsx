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
      <div className="error" role="alert" style={{ margin: 16 }}>
        Something went wrong while showing this screen.{" "}
        <button className="chip" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}
