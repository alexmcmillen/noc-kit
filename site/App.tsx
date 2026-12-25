import { Suspense, lazy } from "react";
import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import { event } from "../event/config";
import { extras } from "../event/extras";
import Noc from "./pages/noc";

const Hunt = lazy(() => import("./pages/hunt"));
const Dataset = lazy(() => import("./pages/dataset"));
const ApiDocs = lazy(() => import("./pages/api-docs"));
const Track = lazy(() => import("./pages/track"));
const extraPages = extras.pages.map((p) => ({ path: p.path, Page: lazy(p.load) }));

function Blank({ children }: { children?: React.ReactNode }) {
  return (
    <main className="min-h-screen bg-[#050a06] p-8 font-mono text-sm text-emerald-500">{children}</main>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<Blank />}>
        <Routes>
          <Route path="/" element={<Noc />} />
          <Route path="/hunt" element={<Hunt />} />
          {event.privacy.tracker && <Route path="/track" element={<Track />} />}
          <Route path="/dataset" element={<Dataset />} />
          <Route path="/api" element={<ApiDocs />} />
          {extraPages.map(({ path, Page }) => (
            <Route key={path} path={path} element={<Page />} />
          ))}
          <Route
            path="*"
            element={
              <Blank>
                404: no route to host. <Link to="/" className="underline">Back to the NOC</Link>
              </Blank>
            }
          />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
