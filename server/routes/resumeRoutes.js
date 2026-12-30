const express = require('express');
const path = require('path');
const multer = require('multer');
delete global.DOMMatrix; // Fixes pdf-parse crashing in Node.js 21+ environments
const pdf = require('pdf-parse');
const { GoogleGenerativeAI, SchemaType } = require("@google/generative-ai");
const fs = require('fs');
const puppeteer = require('puppeteer-core');
const chromium = require('@sparticuz/chromium');
const JSON5 = require('json5');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Try models in order; retry transient errors (429/5xx) with backoff.
// gemini-flash-latest tracks the newest Flash model and hits demand spikes (503).
async function generateWithFallback(genAI, prompt) {
  const models = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest'];
  let lastError;
  for (const modelName of models) {
    const model = genAI.getGenerativeModel({ model: modelName });
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const result = await model.generateContent(prompt);
        return result.response.text();
      } catch (err) {
        lastError = err;
        const status = err.status || err.response?.status;
        const transient = [429, 500, 502, 503, 504].includes(status);
        console.error(`Gemini ${modelName} attempt ${attempt + 1} failed (${status || err.message})`);
        if (!transient) break;
        if (attempt < 2) await sleep(1000 * 2 ** attempt); // 1s, 2s
      }
    }
  }
  throw lastError;
}

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB

const escapeHtml = (value) => {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

const sanitizeUrl = (url) => {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
      return parsed.href;
    }
    return '';
  } catch {
    return '';
  }
};

const getAIPrompt_JSON = (resumeText, jobDescription) => {
  return `
    You are a world-class resume designer and data extractor. Your task is to analyze the user's resume text, improve the content based on the job description, and structure the result into a precise JSON object.

    **CONTENT IMPROVEMENT INSTRUCTIONS (MOST IMPORTANT):**
    1.  **Analyze and Rewrite:** Rewrite every project and experience bullet point to be more professional.
    2.  **Use the STAR Method:** For each bullet point, implicitly follow the STAR method (Situation, Task, Action, Result). Describe the action taken and, critically, the positive RESULT.
    3.  **Truthful Metrics Only:** Only use numbers and metrics that already exist in the original resume text. Never invent, estimate, or add metrics, results, percentages, or achievements that are not in the original resume.
    4.  **Use Powerful Action Verbs:** Start bullet points with verbs like "Architected," "Engineered," "Optimized," "Implemented," "Spearheaded."
    5. keep CGPA in Education section if available, but do not add it if not present in the original resume.

    **CRITICAL DATA & LINK EXTRACTION RULES:**
    1.  **CONTACT & PROFILE LINKS:** Your most important task is to meticulously scan the ENTIRE resume text to find all personal profile links. Create a 'links' object and populate it with any URLs you find for: "github", "linkedin", "leetcode".
    2.  **PROJECT-SPECIFIC LINKS:** If a URL is associated with a specific project, you MUST place that URL in the 'link' key for THAT project object ONLY.
    3.  **PRESERVE CONTACT INFO:** You MUST use the exact name, email, and phone number from the original resume.

    **JSON STRUCTURE INSTRUCTIONS (VERY IMPORTANT):**
    -   Return ONLY a single, raw JSON object. Do not wrap it in markdown.
    -   The root object must have keys: "name", "contact", "links", "summary", "projects", "education", "skills", "achievements".
    -   "contact" must be an object with "email", "phone", "location".
    -   **CRITICAL FOR SKILLS:** "skills" must be an array of objects. Each object MUST have two keys: "category" (e.g., "Programming Languages") and "items" (a single string of comma-separated skills, e.g., "C, C++, JavaScript, Python").
    -   "projects" must be an array of objects, each with "title", "description" (an array of rewritten strings), and an optional "link".
    -   If a section is empty, return an empty array or object for it.

    **Job Description:**
    ---
    ${jobDescription}
    ---

    **Original Resume Text:**
    ---
    ${resumeText}
    ---

    Now, generate the complete, enhanced resume as a single, valid JSON object.
    `;
};

const resumeSchema = {
  type: SchemaType.OBJECT,
  properties: {
    name: { type: SchemaType.STRING },
    contact: {
      type: SchemaType.OBJECT,
      properties: {
        email: { type: SchemaType.STRING },
        phone: { type: SchemaType.STRING },
        location: { type: SchemaType.STRING },
      },
    },
    links: {
      type: SchemaType.OBJECT,
      properties: {
        github: { type: SchemaType.STRING },
        linkedin: { type: SchemaType.STRING },
        leetcode: { type: SchemaType.STRING },
      },
    },
    summary: { type: SchemaType.STRING },
    education: {
      type: SchemaType.ARRAY,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          university: { type: SchemaType.STRING },
          degree: { type: SchemaType.STRING },
          date: { type: SchemaType.STRING },
          gpa: { type: SchemaType.STRING },
        },
      },
    },
    projects: {
      type: SchemaType.ARRAY,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          title: { type: SchemaType.STRING },
          tech: { type: SchemaType.STRING },
          link: { type: SchemaType.STRING },
          description: {
            type: SchemaType.ARRAY,
            items: { type: SchemaType.STRING },
          },
        },
        required: ["title", "description"],
      },
    },
    skills: {
      type: SchemaType.ARRAY,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          category: { type: SchemaType.STRING },
          items: { type: SchemaType.STRING },
        },
        required: ["category", "items"],
      },
    },
    achievements: {
      type: SchemaType.ARRAY,
      items: { type: SchemaType.STRING },
    },
  },
  required: ["name", "skills", "projects", "education"],
};

const getResumeHTML = (data) => {
  const { name, contact = {}, links = {}, summary, projects = [], education = [], skills = [], achievements = [] } = data;

  const icons = {
    location: `<svg width="1em" height="1em" viewBox="0 0 16 16" fill="currentColor" style="vertical-align: -0.125em; margin-right: 0.3em;"><path d="M8 16s6-5.686 6-10A6 6 0 0 0 2 6c0 4.314 6 10 6 10zm0-7a3 3 0 1 1 0-6 3 3 0 0 1 0 6z"/></svg>`,
    phone: `<svg width="1em" height="1em" viewBox="0 0 16 16" fill="currentColor" style="vertical-align: -0.125em; margin-right: 0.3em;"><path d="M3.654 1.328a.678.678 0 0 0-1.015-.063L1.605 2.3c-.483.484-.661 1.169-.45 1.77a17.568 17.568 0 0 0 4.168 6.608 17.569 17.569 0 0 0 6.608 4.168c.601.211 1.286.033 1.77-.45l1.034-1.034a.678.678 0 0 0-.063-1.015l-2.307-1.794a.678.678 0 0 0-.58-.122l-2.19.547a1.745 1.745 0 0 1-1.657-.459L5.482 8.062a1.745 1.745 0 0 1-.46-1.657l.548-2.19a.678.678 0 0 0-.122-.58L3.654 1.328zM1.884.511a1.745 1.745 0 0 1 2.612.163l2.292 1.757c.36.276.527.739.432 1.18l-.38.963a.636.636 0 0 0 .124.634l3.018 3.018a.636.636 0 0 0 .634.124l.963-.38a1.125 1.125 0 0 1 1.18.432l1.757 2.292a1.745 1.745 0 0 1 .163 2.612l-1.034 1.034c-.74.74-1.846 1.065-2.877.702a18.634 18.634 0 0 1-7.01-4.42 18.634 18.634 0 0 1-4.42-7.009c-.363-1.031-.038-2.137.703-2.877L1.885.513z"/></svg>`,
    email: `<svg width="1em" height="1em" viewBox="0 0 16 16" fill="currentColor" style="vertical-align: -0.125em; margin-right: 0.3em;"><path d="M.05 3.555A2 2 0 0 1 2 2h12a2 2 0 0 1 1.95 1.555L8 8.414.05 3.555zM0 4.697v7.104l5.803-3.558L0 4.697zM6.761 8.83l-6.57 4.027A2 2 0 0 0 2 14h12a2 2 0 0 0 1.808-1.144l-6.57-4.027L8 9.586l-1.239-.757zm3.436-.586L16 11.801V4.697l-5.803 3.546z"/></svg>`,
    github: `<svg width="1em" height="1em" viewBox="0 0 16 16" fill="currentColor" style="vertical-align: -0.125em; margin-right: 0.3em;"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.012 8.012 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>`,
  };

  const createList = (items) => (Array.isArray(items) ? items : []).map(item => `<li>${escapeHtml(item)}</li>`).join('');
  const safeName = escapeHtml(name || '');
  const safeEmailHref = contact.email ? sanitizeUrl(`mailto:${String(contact.email).trim()}`) : '';
  const safeGithubHref = sanitizeUrl(links.github);

  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <title>${safeName}'s Resume</title>
        <style>
            @import url('https://fonts.googleapis.com/css2?family=Lato:wght@400;700&display=swap');
            body { font-family: 'Lato', sans-serif; font-size: 11pt; line-height: 1.5; color: #333333; }
            .page { width: 8.5in; box-sizing: border-box; padding: 0.8in; }
            a { color: #0073b1; text-decoration: none; }
            a:hover { text-decoration: underline; }
            .header { text-align: center; margin-bottom: 25px; }
            h1 { font-size: 32pt; margin: 0; font-weight: 700; }
            .contact-info { margin-top: 10px; font-size: 10pt; display: flex; justify-content: center; align-items: center; flex-wrap: wrap; gap: 5px 20px; color: #555555; }
            .contact-item { display: inline-flex; align-items: center; }
            section { margin-bottom: 20px; }
            h2 { font-size: 14pt; font-weight: 700; text-transform: uppercase; letter-spacing: 2px; border-bottom: 1.5px solid #333333; padding-bottom: 5px; margin-bottom: 10px; }
            .entry { margin-bottom: 15px; }
            .entry-header { display: flex; justify-content: space-between; align-items: baseline; font-weight: 700; margin-bottom: 2px; }
            .title { font-size: 12pt; }
            .date { font-style: italic; color: #555555; }
            .sub-header { font-weight: 400; font-style: italic; color: #555555; }
            ul { padding-left: 18px; margin-top: 8px; }
            li { margin-bottom: 5px; }
            .skills-list { list-style-type: none; padding-left: 0; }
            .skills-list li { display: flex; margin-bottom: 5px; }
            .skills-list strong { font-weight: 700; min-width: 150px; }
        </style>
    </head>
    <body>
        <div class="page">
            <div class="header">
                <h1>${safeName}</h1>
                <div class="contact-info">
                    ${contact.location ? `<span class="contact-item">${icons.location}${escapeHtml(contact.location)}</span>` : ''}
                    ${contact.phone ? `<span class="contact-item">${icons.phone}${escapeHtml(contact.phone)}</span>` : ''}
                    ${contact.email ? (safeEmailHref ? `<a class="contact-item" href="${escapeHtml(safeEmailHref)}">${icons.email}${escapeHtml(contact.email)}</a>` : `<span class="contact-item">${icons.email}${escapeHtml(contact.email)}</span>`) : ''}
                    ${safeGithubHref ? `<a class="contact-item" href="${escapeHtml(safeGithubHref)}" target="_blank" rel="noopener noreferrer">${icons.github}GitHub</a>` : ''}
                </div>
            </div>

            ${summary ? `<section><h2>Summary</h2><p>${escapeHtml(summary)}</p></section>` : ''}

            ${education.length > 0 ? `
            <section>
                <h2>Education</h2>
                ${education.map(e => `
                <div class="entry">
                    <div class="entry-header">
                        <span class="title">${escapeHtml(e.university || '')}</span>
                        <span class="date">${escapeHtml(e.date || '')}</span>
                    </div>
                    <div class="sub-header">${escapeHtml(e.degree || '')}</div>
                    ${e.gpa ? `<div>${escapeHtml(e.gpa)}</div>` : ''}
                </div>`).join('')}
            </section>` : ''}

            ${projects.length > 0 ? `
            <section>
                <h2>Projects</h2>
                ${projects.map(p => {
                    const safeProjectLink = sanitizeUrl(p.link);
                    return `
                <div class="entry">
                    <div class="entry-header">
                        <span class="title">${escapeHtml(p.title || '')}</span>
                        <span class="date">
                            ${safeProjectLink ? `<a href="${escapeHtml(safeProjectLink)}" target="_blank" rel="noopener noreferrer">${icons.github} GitHub Link</a>` : ''}
                        </span>
                    </div>
                    ${p.tech ? `<div class="sub-header">${escapeHtml(p.tech)}</div>` : ''}
                    <ul>${createList(p.description)}</ul>
                </div>`;
                }).join('')}
            </section>` : ''}

            ${skills.length > 0 ? `
            <section>
                <h2>Skills</h2>
                <ul class="skills-list">
                    ${skills.map(s => `<li><strong>${escapeHtml(s.category || '')}:</strong> <span>${escapeHtml(s.items || '')}</span></li>`).join('')}
                </ul>
            </section>` : ''}

            ${achievements.length > 0 ? `
            <section>
                <h2>Achievements</h2>
                <ul>${createList(achievements.map(a => (typeof a === 'string' ? a : a?.description)))}</ul>
            </section>` : ''}
        </div>
    </body>
    </html>`;
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB max file size limit
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new Error('Only PDF files are allowed. Please upload a valid PDF document.'));
    }
  },
});

const uploadResumeMiddleware = (req, res, next) => {
  upload.single('resume')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'File size exceeds limit of 10MB.' });
      }
      return res.status(400).json({ error: err.message });
    } else if (err) {
      return res.status(400).json({ error: err.message });
    }
    next();
  });
};

router.post('/analyze', uploadResumeMiddleware, async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No resume file uploaded.' });
  }

  let browser = null;

  try {
    const { jobDescription } = req.body;
    if (!jobDescription || !jobDescription.trim()) {
      return res.status(400).json({ error: 'Job description is required.' });
    }

    const dataBuffer = req.file.buffer;
    let resumeText = '';
    try {
      const data = await pdf(dataBuffer);
      resumeText = data.text ? data.text.trim() : '';
    } catch (pdfError) {
      console.error('PDF parsing error:', pdfError.message);
      return res.status(400).json({
        error: 'Unable to parse PDF. The file may be corrupted or password-protected.'
      });
    }

    if (!resumeText || resumeText.length < 50) {
      return res.status(400).json({
        error: 'Uploaded PDF contains no readable text. Scanned or image-only PDFs are not supported.'
      });
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: 'AI service is not configured.' });
    }
    const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    const model = genAI.getGenerativeModel({
      model: "gemini-3.5-flash-lite",
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: resumeSchema,
      },
    });

    const prompt = getAIPrompt_JSON(resumeText, jobDescription);
    console.log("Calling Gemini API...");
    let result;
    try {
      result = await model.generateContent(prompt);
    } catch (geminiError) {
      console.error("Gemini API call failed:", geminiError.message, geminiError.status || '');
      throw new Error(`AI service error: ${geminiError.message}`);
    }
    const response = await result.response;
    let rawTextFromAI = response.text();
    console.log("Gemini raw response length:", rawTextFromAI.length);

    let resumeData;
    try {
      resumeData = JSON.parse(rawTextFromAI);
    } catch (e) {
      console.error("Failed to parse JSON from AI response:", rawTextFromAI.substring(0, 500));
      throw new Error("The AI returned an unrecoverable data format.");
    }

    console.log("Successfully parsed resume data from AI.");

    const htmlContent = getResumeHTML(resumeData);

    // Use puppeteer-core + @sparticuz/chromium (works on Render free tier)
    browser = await puppeteer.launch({
      args: chromium.args,
      defaultViewport: chromium.defaultViewport,
      executablePath: await chromium.executablePath(),
      headless: chromium.headless,
    });

    const page = await browser.newPage();
    await page.setContent(htmlContent, { waitUntil: 'networkidle0' });
    const pdfBuffer = await page.pdf({ format: 'A4', printBackground: true });

    console.log("PDF generated successfully.");

      console.log("PDF generated successfully.");

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename=revised-resume.pdf');
      res.send(pdfBuffer);
    } finally {
      await browser.close();
    }
  } catch (error) {
    console.error('Error during resume analysis:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: error.message || 'An error occurred during resume analysis.' });
    }
  } finally {
    if (browser) {
      try {
        await browser.close();
        console.log("Puppeteer browser closed successfully.");
      } catch (closeError) {
        console.error("Error closing browser:", closeError);
      }
    }
  }
});

module.exports = router;
