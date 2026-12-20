import { useEffect, useRef, useState } from "react";
import axios from "axios";
import {
  ArrowRight, BadgeCheck, Camera, Check, CheckCircle2, ChevronDown,
  CircleAlert, Clock3, ImagePlus, Lightbulb, LoaderCircle, LockKeyhole,
  RefreshCw, ShieldCheck, Sparkles, Star, UploadCloud, X
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "http://localhost:5000";
const MAX_SIZE = 8 * 1024 * 1024;
const ACCEPT = ["image/jpeg", "image/png", "image/webp"];

function fileError(file) {
  if (!ACCEPT.includes(file.type)) return `${file.name}: choose a JPG, PNG or WEBP image.`;
  if (file.size > MAX_SIZE) return `${file.name}: image must be 8 MB or smaller.`;
  return "";
}

function ScoreRing({ score }) {
  const circumference = 2 * Math.PI * 46;
  return (
    <div className="score-ring">
      <svg viewBox="0 0 112 112" aria-label={`Score ${score} out of 10`}>
        <circle className="ring-track" cx="56" cy="56" r="46" />
        <circle className="ring-value" cx="56" cy="56" r="46"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - score / 10)} />
      </svg>
      <div className="ring-copy"><strong>{score.toFixed(1)}</strong><span>/ 10</span></div>
    </div>
  );
}

function DimensionBar({ label, value }) {
  return (
    <div className="dimension">
      <div className="dimension-top"><span>{label}</span><strong>{Number(value).toFixed(1)}/10</strong></div>
      <div className="bar-track"><div className="bar-fill" style={{ width: `${value * 10}%` }} /></div>
    </div>
  );
}

function ResultCard({ result, imageUrl, rank }) {
  const [showRubric, setShowRubric] = useState(false);
  const labels = [
    ["Face visibility & clarity", "faceVisibility"],
    ["Lighting & image quality", "lightingQuality"],
    ["Pose & composition", "poseComposition"],
    ["Expression & eye contact", "expressionEyeContact"],
    ["Background", "background"],
    ["Natural presentation", "naturalPresentation"]
  ];
  return (
    <section className="result-card">
      <div className="result-head">
        <div className="result-photo-wrap">
          {imageUrl && <img className="result-photo" src={imageUrl} alt="Your uploaded photo" />}
          {rank && <span className="rank-chip">Rank #{rank}</span>}
        </div>
        <div className="result-overview">
          <span className="eyebrow">YOUR PHOTO REPORT</span>
          <ScoreRing score={result.score} />
          <span className={`verdict ${result.suitable ? "good" : "caution"}`}>
            {result.suitable ? <CheckCircle2 size={16} /> : <CircleAlert size={16} />}
            {result.verdict}
          </span>
          <p className="verdict-reason">{result.verdictReason}</p>
        </div>
      </div>

      <div className="summary-line"><Sparkles size={17} /><p>{result.summary}</p></div>

      <div className="result-grid">
        <div className="insight-panel">
          <h3><CheckCircle2 size={18} /> What's working</h3>
          <ul className="insight-list positive">
            {result.strengths.map((item, i) => <li key={i}><Check size={15} />{item}</li>)}
          </ul>
        </div>
        <div className="insight-panel">
          <h3><Lightbulb size={18} /> Improve your photo</h3>
          <ul className="insight-list">
            {result.improvements.map((item, i) => <li key={i}><ArrowRight size={15} />{item}</li>)}
          </ul>
        </div>
      </div>

      <div className="dimensions-panel">
        <div className="section-heading"><div><span className="eyebrow">THE BREAKDOWN</span><h3>What shaped your score</h3></div><span className="confidence">Model confidence: {Math.round(result.confidence * 10)}%</span></div>
        {labels.map(([label, key]) => <DimensionBar key={key} label={label} value={result.dimensions[key]} />)}
        <button className="text-toggle" onClick={() => setShowRubric(!showRubric)}>
          How the score is calculated <ChevronDown size={16} className={showRubric ? "rotate" : ""} />
        </button>
        {showRubric && (
          <div className="rubric-note">
            Face visibility 25% · Lighting/image quality 20% · Pose/composition 15% ·
            Expression/eye contact 15% · Background 10% · Natural presentation 15%.
            Safety is a separate suitability check, not a likeability score.
          </div>
        )}
      </div>

      {result.safety?.concern && (
        <div className="safety-alert"><ShieldCheck size={18} /><div><strong>Safety review needed</strong><p>{result.safety.explanation}</p></div></div>
      )}
      <p className="fairness-note"><ShieldCheck size={14} /> This score evaluates photo quality and presentation only—not your looks or identity.</p>
    </section>
  );
}

export default function App() {
  const [mode, setMode] = useState("single");
  const [files, setFiles] = useState([]);
  const [previews, setPreviews] = useState([]);
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);

  useEffect(() => () => previews.forEach(URL.revokeObjectURL), [previews]);

  function setSelected(nextFiles) {
    const list = Array.from(nextFiles || []);
    const count = mode === "single" ? 1 : 3;
    if (!list.length) return;
    if (list.length > count || (mode === "compare" && list.length !== 3)) {
      setError(mode === "single" ? "Choose one photo at a time." : "Select exactly three photos together.");
      return;
    }
    const invalid = list.map(fileError).find(Boolean);
    if (invalid) { setError(invalid); return; }
    previews.forEach(URL.revokeObjectURL);
    setFiles(list);
    setPreviews(list.map(file => URL.createObjectURL(file)));
    setResults([]);
    setError("");
  }

  function changeMode(nextMode) {
    setMode(nextMode);
    previews.forEach(URL.revokeObjectURL);
    setFiles([]);
    setPreviews([]);
    setResults([]);
    setError("");
  }

  async function analyze() {
    if (files.length !== (mode === "single" ? 1 : 3)) {
      setError(mode === "single" ? "Please choose one photo first." : "Please choose exactly three photos.");
      return;
    }
    setLoading(true);
    setError("");
    setResults([]);
    const form = new FormData();
    if (mode === "single") form.append("photo", files[0]);
    else files.forEach(file => form.append("photos", file));
    try {
      const response = await axios.post(`${API}/api/${mode === "single" ? "analyze" : "compare"}`, form, {
        headers: { "Content-Type": "multipart/form-data" },
        timeout: 120000
      });
      setResults(mode === "single" ? [response.data] : response.data.results);
    } catch (err) {
      setError(err.response?.data?.error || (err.code === "ECONNABORTED"
        ? "Analysis took too long. Please try again."
        : "Could not reach the analysis server. Make sure the backend is running on port 5000."));
    } finally {
      setLoading(false);
    }
  }

  function reset() {
    previews.forEach(URL.revokeObjectURL);
    setFiles([]); setPreviews([]); setResults([]); setError("");
    if (inputRef.current) inputRef.current.value = "";
  }

  const ready = files.length === (mode === "single" ? 1 : 3);

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#"><span className="brand-mark"><Camera size={19} /></span><span>datepe<span className="brand-dot">.</span></span></a>
        <div className="topbar-right"><span className="private-label"><LockKeyhole size={13} /> Private photo analysis</span><span className="topbar-divider" /><span className="beta-label">PHOTO LAB</span></div>
      </header>

      <main>
        <section className="hero">
          <div className="hero-badge"><Sparkles size={14} /> YOUR PROFILE, YOUR BEST FIRST IMPRESSION</div>
          <h1>Make your first photo<br /><span>count.</span></h1>
          <p className="hero-sub">Get honest, practical feedback on your dating profile photo. Better lighting, clearer framing, a stronger first impression.</p>
          <div className="hero-points"><span><CheckCircle2 size={15} /> Photo quality, not appearance</span><span><ShieldCheck size={15} /> No identity recognition</span></div>
        </section>

        <section className="workspace">
          <div className="workspace-head">
            <div><span className="eyebrow">PHOTO ANALYZER</span><h2>Let's review your photo</h2></div>
            <div className="mode-switch">
              <button className={mode === "single" ? "active" : ""} onClick={() => changeMode("single")}>One photo</button>
              <button className={mode === "compare" ? "active" : ""} onClick={() => changeMode("compare")}>Compare 3</button>
            </div>
          </div>

          {!previews.length ? (
            <div className={`dropzone ${dragging ? "dragging" : ""}`}
              onDragOver={e => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={e => { e.preventDefault(); setDragging(false); setSelected(e.dataTransfer.files); }}
              onClick={() => inputRef.current?.click()}>
              <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" multiple={mode === "compare"} hidden
                onChange={e => setSelected(e.target.files)} />
              <div className="upload-icon"><UploadCloud size={27} /></div>
              <h3>{mode === "single" ? "Drop your photo here" : "Drop your 3 photos here"}</h3>
              <p>or click to browse from your device</p>
              <span className="upload-button"><ImagePlus size={16} /> Choose {mode === "single" ? "photo" : "3 photos"}</span>
              <span className="file-hint">JPG, PNG or WEBP · Up to 8 MB each</span>
            </div>
          ) : (
            <div className={`preview-grid ${mode === "single" ? "single-preview" : ""}`}>
              {previews.map((src, index) => (
                <div className="preview-item" key={src}>
                  <img src={src} alt={`Selected photo ${index + 1}`} />
                  <span className="preview-number">PHOTO {index + 1}</span>
                  <button className="remove-photo" aria-label={`Remove photo ${index + 1}`} onClick={reset}><X size={15} /></button>
                  <span className="preview-name">{files[index]?.name}</span>
                </div>
              ))}
              
            </div>
          )}

          {error && <div className="error-banner"><CircleAlert size={17} />{error}</div>}

          <div className="action-row">
            <button className="analyze-button" disabled={!ready || loading} onClick={analyze}>
              {loading ? <><LoaderCircle className="spin" size={17} /> Analyzing...</> : <><Sparkles size={17} /> Analyze {mode === "single" ? "my photo" : "all 3 photos"} <ArrowRight size={16} /></>}
            </button>
          </div>
          {loading && <div className="loading-card"><div className="loading-orb"><Sparkles size={22} /></div><div><strong>Looking at the details that matter...</strong><p>Checking clarity, lighting, framing and presentation. This can take a few seconds.</p></div></div>}
        </section>

        {results.length > 0 && (
          <section className="results-section">
            <div className="results-title"><div><span className="eyebrow">YOUR RESULTS</span><h2>{mode === "single" ? "Your photo, reviewed." : "Your photos, ranked."}</h2></div><button className="reset-button" onClick={reset}><RefreshCw size={15} /> Start over</button></div>
            {results.map((result, index) => (
              <ResultCard key={`${result.filename}-${index}`} result={result}
                imageUrl={previews[mode === "single" ? 0 : result.originalIndex]}
                rank={mode === "compare" ? result.rank : null} />
            ))}
            {mode === "compare" && <p className="compare-disclaimer">Photos are ranked by the same weighted photo-presentation rubric. The app does not match faces or verify that the photos show the same person.</p>}
          </section>
        )}

        <section className="how-section">
          <div className="how-heading"><span className="eyebrow">SIMPLE, USEFUL FEEDBACK</span><h2>How it works</h2></div>
          <div className="how-grid">
            <div className="how-card"><span className="step-number">01</span><div className="how-icon"><ImagePlus /></div><h3>Upload</h3><p>Choose the photo you are thinking of using on your profile.</p></div>
            <div className="how-card"><span className="step-number">02</span><div className="how-icon"><Sparkles /></div><h3>Get analyzed</h3><p>Visual checks review clarity, lighting, composition and more.</p></div>
            <div className="how-card"><span className="step-number">03</span><div className="how-icon"><Lightbulb /></div><h3>Improve</h3><p>Get a clear score, useful reasons and practical next steps.</p></div>
          </div>
        </section>

        <div className="bottom-note"><ShieldCheck size={16} /><span>We assess the photo, never the person. Results are suggestions—not a prediction of dating success.</span></div>
      </main>
      <footer><a className="brand footer-brand" href="#"><span className="brand-mark"><Camera size={16} /></span><span>datepe<span className="brand-dot">.</span></span></a><span>Made for a better first impression.</span></footer>
    </div>
  );
}
