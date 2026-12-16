"use client";

import Link from "next/link";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";

/** The top of the Add page: find a series on a site, or put in your own files. One place for both. */
export default function AddTabs(props: { active: "find" | "upload" }) {
  return <Suspense fallback={null}><Tabs {...props} /></Suspense>;
}

function Tabs({ active }: { active: "find" | "upload" }) {
  const params = useSearchParams();
  const series = params?.get("series");
  const q = series ? `?series=${encodeURIComponent(series)}` : "";
  return (
    <>
      <div className="dash-header" style={{ marginBottom: 10 }}>
        <div>
          <h1 className="dash-title">Add</h1>
          <p className="dash-subtitle">{active === "find"
            ? "Search a site, then follow a series or grab single issues."
            : "Your own files: CBZ, ZIP, CBR, RAR, PDF, or a folder of page images."}</p>
        </div>
      </div>
      <div className="tabs" role="tablist">
        <Link href={`/add${q}`} role="tab" aria-selected={active === "find"} className={`tab ${active === "find" ? "active" : ""}`}>Find online</Link>
        <Link href={`/upload${q}`} role="tab" aria-selected={active === "upload"} className={`tab ${active === "upload" ? "active" : ""}`}>Upload files</Link>
      </div>
    </>
  );
}
