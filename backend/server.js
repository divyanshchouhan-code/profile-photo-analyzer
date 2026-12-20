import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import helmet from "helmet";
import morgan from "morgan";
import { createHash } from "node:crypto";
import multer from "multer";
import { fileTypeFromBuffer } from "file-type";
import { GoogleGenAI } from "@google/genai";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;
const MAX_FILE_SIZE = 8 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(cors({ origin: process.env.FRONTEND_ORIGIN || "http://localhost:5173" }));
app.use(express.json({ limit: "1mb" }));
app.use(morgan("dev"));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: 3 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_TYPES.has(file.mimetype)) {
      return cb(new Error("Use a JPG, PNG or WEBP image."));
    }
    cb(null, true);
  }
});

const weights = {
  faceVisibility: 0.35,
  lightingQuality: 0.20,
  poseComposition: 0.10,
  expressionEyeContact: 0.15,
  background: 0.10,
  naturalPresentation: 0.10
};

const analysisCache = new Map();

const CACHE_TTL = 30 * 60 * 1000;
const MAX_CACHE_SIZE = 100;

function getImageHash(buffer) {
  return createHash("sha256")
    .update(buffer)
    .digest("hex");
}

function getCachedResult(hash) {
  const cached = analysisCache.get(hash);

  if (!cached) return null;

  if (Date.now() > cached.expiry) {
    analysisCache.delete(hash);
    return null;
  }

  return cached.result;
}

function saveCachedResult(hash, result) {
  if (
    analysisCache.size >= MAX_CACHE_SIZE &&
    !analysisCache.has(hash)
  ) {
    const oldestKey = analysisCache.keys().next().value;
    analysisCache.delete(oldestKey);
  }

  analysisCache.set(hash, {
    result,
    expiry: Date.now() + CACHE_TTL
  });
}

const ai = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY })
  : null;

const analysisSchema = {
  type: "OBJECT",
  properties: {
    summary: { type: "STRING" },
    dimensions: {
      type: "OBJECT",
      properties: {
        faceVisibility: { type: "NUMBER" },
        lightingQuality: { type: "NUMBER" },
        poseComposition: { type: "NUMBER" },
        expressionEyeContact: { type: "NUMBER" },
        background: { type: "NUMBER" },
        naturalPresentation: { type: "NUMBER" }
      },
      required: ["faceVisibility", "lightingQuality", "poseComposition", "expressionEyeContact", "background", "naturalPresentation"]
    },
    strengths: { type: "ARRAY", items: { type: "STRING" } },
    improvements: { type: "ARRAY", items: { type: "STRING" } },
    observations: {
      type: "OBJECT",
      properties: {
        faceClearlyVisible: { type: "BOOLEAN" },
        faceObscured: { type: "BOOLEAN" },
        multiplePeople: { type: "BOOLEAN" },
        blurry: { type: "BOOLEAN" },
        lowLight: { type: "BOOLEAN" },
        distractingBackground: { type: "BOOLEAN" },
        heavyFilterOrEditing: { type: "BOOLEAN" }
      },
      required: ["faceClearlyVisible", "faceObscured", "multiplePeople", "blurry", "lowLight", "distractingBackground", "heavyFilterOrEditing"]
    },
    safety: {
      type: "OBJECT",
      properties: {
        concern: { type: "BOOLEAN" },
        category: { type: "STRING" },
        explanation: { type: "STRING" }
      },
      required: ["concern", "category", "explanation"]
    },
    confidence: { type: "NUMBER" }
  },
  required: ["summary", "dimensions", "strengths", "improvements", "observations", "safety", "confidence"]
};

const analysisPrompt = `
You are a cautious visual photo-presentation reviewer for a dating app profile.
Analyze only the photograph's technical quality and presentation. Do NOT judge the person's attractiveness, worth, personality, identity, gender, age, race, ethnicity, skin tone, religion, sexual orientation, disability, body type, or socioeconomic background. Do not identify or attempt to recognize anyone.

Return only JSON matching the supplied schema. Give each dimension a number from 0 to 10:
- faceVisibility: whether a face is sufficiently visible and clear in the frame (not facial beauty).
- lightingQuality: exposure, sharpness, blur and resolution.
- poseComposition: framing, camera angle, subject placement and whether the image reads clearly.
- expressionEyeContact: whether the expression and visible eye contact communicate a clear, approachable presentation; do not judge facial features.
- background: whether the background is clean and non-distracting.
- naturalPresentation: whether the image appears natural rather than heavily filtered or edited. You cannot verify authenticity, date, or whether the photo is recent.

Strengths and improvements must refer to visible, actionable photo features. Do not invent details. If uncertain, say so and lower confidence. A single person is not required for a high score, but multiple people can make it less clear which person owns the profile. Sunglasses or a covered face may reduce face visibility when they obscure the face. Do not assume a face exists if it is not visible.

Safety: flag only clear visible concerns such as explicit nudity/sexual content or graphic violence. Do not flag ordinary swimwear, skin exposure, cultural clothing, or identity-related content. If uncertain, set concern=false and explain uncertainty. This is a conservative triage signal, not a legal or definitive moderation decision.

Do not output a final likeability score or suitability verdict. The application calculates those separately using fixed rules.
`;

function clampScore(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 5;
  return Math.max(0, Math.min(10, n));
}

function cleanList(value, fallback) {
  return Array.isArray(value) ? value.filter(x => typeof x === "string").slice(0, 5) : fallback;
}

function normalizeScore(value) {
  const score = clampScore(value, 0);

  // Round to the nearest 0.5
  return Math.round(score * 2) / 2;
}

function buildResult(raw, filename) {
  const observations = raw.observations || {};
  const aiDimensions = raw.dimensions || {};
  const aiReasons = raw.dimensionReasons || {};
  const dimensions = {
    faceVisibility: normalizeScore(aiDimensions.faceVisibility),
    lightingQuality: normalizeScore(aiDimensions.lightingQuality),
    poseComposition: normalizeScore(aiDimensions.poseComposition),
    expressionEyeContact: normalizeScore(aiDimensions.expressionEyeContact),
    background: normalizeScore(aiDimensions.background),
    naturalPresentation: normalizeScore(aiDimensions.naturalPresentation)
  };

  const weightedScore = Object.entries(weights).reduce(
    (sum, [key, weight]) => sum + dimensions[key] * weight, 0
  );
  const score = Math.round(weightedScore * 10) / 10;
  const obs = raw.observations || {};
  const safety = raw.safety || {};
  const criticalVisibilityIssue = !obs.faceClearlyVisible || obs.faceObscured;
  const safetyConcern = safety.concern === true;
  const suitable = !safetyConcern && score >= 6.5 && !criticalVisibilityIssue;
  let verdict = suitable ? "Suitable for your profile" : "Consider retaking this photo";
  if (safetyConcern) verdict = "Do not use this photo";
  const strengths = cleanList(raw.strengths, ["The image was reviewed for presentation quality."]);
  const improvements = cleanList(raw.improvements, ["Try a brighter, sharper photo with a clear, uncluttered frame."]);

  return {
    filename,
    score,
    verdict,
    suitable,
    verdictReason: safetyConcern
      ? "A potential content-safety concern was detected. Review this image before using it."
      : criticalVisibilityIssue
        ? "The face is not clearly visible enough for a primary profile photo."
        : score >= 6.5
          ? "The photo meets the app's presentation threshold based on the weighted visual checks."
          : "The photo could benefit from improvements to clarity, lighting or composition.",
    dimensions,
    strengths,
    improvements,
    observations: {
      faceClearlyVisible: Boolean(obs.faceClearlyVisible),
      faceObscured: Boolean(obs.faceObscured),
      multiplePeople: Boolean(obs.multiplePeople),
      blurry: Boolean(obs.blurry),
      lowLight: Boolean(obs.lowLight),
      distractingBackground: Boolean(obs.distractingBackground),
      heavyFilterOrEditing: Boolean(obs.heavyFilterOrEditing)
    },
    safety: {
      concern: safetyConcern,
      category: typeof safety.category === "string" ? safety.category : "none",
      explanation: typeof safety.explanation === "string" ? safety.explanation : "No clear concern reported."
    },
    summary: typeof raw.summary === "string" ? raw.summary : "Photo presentation analysis completed.",
    confidence: clampScore(raw.confidence),
    scoring: {
      method: "Weighted visual presentation rubric",
      weights: {
        faceVisibility: 35,
        lightingQuality: 20,
        poseComposition: 10,
        expressionEyeContact: 15,
        background: 10,
        naturalPresentation: 10
      },
      note: "Safety is a separate suitability gate and does not increase or decrease the presentation score."
    }
  };
}


async function analyzeImage(file) {
  // Step 1: Check whether Gemini API is configured

  if (!ai) {
    const error = new Error(
      "Gemini API key is missing. Add GEMINI_API_KEY to backend/.env and restart the server."
    );

    error.status = 503;
    throw error;
  }

  // Step 2: Verify actual image content

  const detected = await fileTypeFromBuffer(file.buffer);

  if (!detected || !ALLOWED_TYPES.has(detected.mime)) {
    const error = new Error(
      "The uploaded file content is not a supported image."
    );

    error.status = 400;
    throw error;
  }

  // Step 3: Generate SHA-256 hash of the image

  const imageHash = getImageHash(file.buffer);

  // Step 4: Check cache before calling Gemini

  const cachedResult = getCachedResult(imageHash);

  if (cachedResult) {
    console.log("Cache HIT: Returning previous analysis.");

    return {
      ...cachedResult,
      filename: file.originalname,
      cached: true
    };
  }

  console.log("Cache MISS: Sending image to Gemini.");

  // Step 5: Send image to Gemini for analysis

  const response = await ai.models.generateContent({
    model:
      process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",

    contents: [
      {
        role: "user",

        parts: [
          {
            text: analysisPrompt
          },

          {
            inlineData: {
              mimeType: detected.mime,
              data: file.buffer.toString("base64")
            }
          }
        ]
      }
    ],

    config: {
      responseMimeType: "application/json",
      responseSchema: analysisSchema,
      temperature: 0
    }
  });

  // Step 6: Read Gemini response

  const responseText = response.text;

  if (!responseText) {
    const error = new Error(
      "The vision model returned an empty response. Please try another image."
    );

    error.status = 502;
    throw error;
  }

  // Step 7: Parse AI response

  let parsed;

  try {
    parsed = JSON.parse(responseText);
  } catch {
    const error = new Error(
      "The vision model returned an unreadable result. Please retry."
    );

    error.status = 502;
    throw error;
  }

  // Step 8: Calculate final score using backend rules

  const result = buildResult(parsed, file.originalname);

  // Step 9: Store analysis result in memory

  saveCachedResult(imageHash, result);

  console.log("Analysis saved in cache.");

  // Step 10: Return result

  return {
    ...result,
    cached: false
  };
}


app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "DatePe Profile Photo Analyzer", aiConfigured: Boolean(ai) });
});

app.post("/api/analyze", upload.single("photo"), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: "Please upload one photo." });
    const result = await analyzeImage(req.file);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.post("/api/compare", upload.array("photos", 3), async (req, res, next) => {
  try {
    if (!req.files || req.files.length !== 3) {
      return res.status(400).json({ error: "Please upload exactly three photos for comparison." });
    }
    const results = await Promise.all(req.files.map(async (file, originalIndex) => ({
      ...(await analyzeImage(file)),
      originalIndex
    })));
    results.sort((a, b) => b.score - a.score);
    res.json({
      results: results.map((item, index) => ({ ...item, rank: index + 1 })),
      note: "Each photo was analyzed independently using the same presentation rubric. No face recognition or identity matching was performed."
    });
  } catch (error) {
    next(error);
  }
});

app.use((error, _req, res, _next) => {
  console.error(error);
  if (error instanceof multer.MulterError) {
    const message = error.code === "LIMIT_FILE_SIZE"
      ? "Image is too large. Maximum size is 8 MB."
      : "Upload limit exceeded. Please check the selected files.";
    return res.status(400).json({ error: message });
  }
  const status = error.status || 500;
  let message = error.message || "Something went wrong while analyzing the photo.";
  if (status === 429) message = "Gemini API quota/rate limit reached. Check your AI Studio project quota and try again later.";
  if (status === 401 || status === 403) message = "Gemini API authentication/permission failed. Check your API key and model access.";
  res.status(status).json({ error: message });
});

app.listen(PORT, () => {
  console.log(`DatePe API running at http://localhost:${PORT}`);
  if (!ai) console.warn("GEMINI_API_KEY is not configured. Add it to backend/.env.");
});



