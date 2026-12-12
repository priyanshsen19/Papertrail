"use client";

import { useEffect, useState } from "react";

/** Shown on the home page right after an account was deleted (/?deleted=1). */
export function DeletedNotice() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("deleted") === "1") {
      setShow(true);
      window.history.replaceState(null, "", "/");
    }
  }, []);
  if (!show) return null;
  return (
    <div role="status" className="border-b border-accent/20 bg-accent-soft px-5 py-3 text-center text-sm text-accent-deep">
      Your account and all of its documents have been deleted.
      <button type="button" onClick={() => setShow(false)} className="ml-3 font-semibold underline-offset-2 hover:underline">
        Dismiss
      </button>
    </div>
  );
}
