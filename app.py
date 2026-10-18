import base64
import hashlib
import json
import os
import random
import re
import threading
import time
from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor

import requests
from dotenv import load_dotenv
from flask import Flask, abort, jsonify, request, send_from_directory

load_dotenv()

app = Flask(__name__, static_folder=".", static_url_path="")
# The biggest legitimate body is an uploaded reference image (re-encoded by the
# page to well under 2 MB); anything much larger is not a drawing.
app.config["MAX_CONTENT_LENGTH"] = 12 * 1024 * 1024

OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY")
OPENAI_IMAGES_GEN_URL = "https://api.openai.com/v1/images/generations"
OPENAI_IMAGES_EDIT_URL = "https://api.openai.com/v1/images/edits"
OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions"
# Tried in order; if OpenAI retires one (404 model_not_found) the next is used
# automatically. Set CRITIC_MODEL to force a specific model first.
CRITIC_MODELS = [
    m for m in (os.environ.get("CRITIC_MODEL"), "gpt-5.4", "gpt-5.4-mini", "gpt-4.1", "gpt-4o") if m
]
CRITIC_REASONING_EFFORT = os.environ.get("CRITIC_REASONING_EFFORT", "low")
_critic_model_index = 0

# Every submission is read by a few different *people*, each in their own
# request, so they genuinely differ in voice, taste and strictness instead of
# being three costumes on one AI writer. Kept in English only; the model is told
# to answer in the requested language and to localize the role description.
NUM_CRITIQUES = 3

CRITIC_PERSONAS = [
    {
        "name": "Odile",
        "role": "retired painting professor",
        "voice": "dry, precise, a little imperious; short declarative sentences and the occasional deadpan aside",
        "taste": "drawing fundamentals, proportion, whether the marks look decided or hesitant; no patience for filler or prettiness for its own sake",
        "quirk": "You tend to ask one pointed question instead of giving an order.",
        "grading": "You grade tough: most things land between 3 and 6, and an 8 is rare.",
    },
    {
        "name": "Dev",
        "role": "tattoo apprentice",
        "voice": "fast, casual, lots of energy, light slang that doesn't try too hard",
        "taste": "bold line work, contrast and attitude; bored by anything safe or tidy, in love with work that looks like someone really meant it",
        "quirk": "You picture things as tattoos, stickers or zine covers.",
        "grading": "You swing hard: a 9 for something with guts, a 3 for something timid.",
    },
    {
        "name": "Hana",
        "role": "elementary school art teacher",
        "voice": "warm and curious; visibly delighted by small details but never talks down to anyone",
        "taste": "playfulness, effort, the story a drawing seems to be telling, happy accidents",
        "quirk": "You wonder out loud what's going on in the picture.",
        "grading": "You grade generously but still tell the truth: rarely below 4, happy to give 8s.",
    },
    {
        "name": "Walt",
        "role": "retired sign painter",
        "voice": "plainspoken and gruff, short sentences, zero art jargon",
        "taste": "clean execution, readability from across a room, colors that hold up, steady hands",
        "quirk": "You explain how you'd fix something with a practical trick from the shop.",
        "grading": "You're fair but stingy: a 5 is a good day, and an 8 means you'd hang it in your garage.",
    },
    {
        "name": "Priya",
        "role": "gallery curator",
        "voice": "articulate and quick, a little wry, aware that she sometimes sounds highbrow",
        "taste": "concept, context, how it would look on a wall, what it seems to be answering",
        "quirk": "You compare it to a kind of show or an everyday object, and you never name-drop famous artists.",
        "grading": "You're measured: scores track ambition as much as execution, usually between 4 and 8.",
    },
    {
        "name": "Theo",
        "role": "comic book colorist",
        "voice": "nerdy and excitable, specific to the point of being funny",
        "taste": "color relationships, light versus dark, mood through palette, readability at a glance",
        "quirk": "You name colors precisely (like 'muddy teal' or 'hot coral') and talk about values like contrast sliders.",
        "grading": "You're color-first: a great palette lifts a weak drawing, a muddy one sinks a strong one.",
    },
    {
        "name": "Noor",
        "role": "art therapist",
        "voice": "gentle and thoughtful, careful not to over-interpret, comfortable saying you're not sure",
        "taste": "feeling, the energy in the marks, what the piece might be carrying emotionally",
        "quirk": "You say what it makes you feel instead of what it supposedly means.",
        "grading": "You're kind and calm: usually 5 to 8, and you explain the number gently.",
    },
    {
        "name": "Sam",
        "role": "16-year-old digital artist",
        "voice": "casual and direct, a bit blunt, internet-native but never cringe",
        "taste": "style, clarity, whether it looks cool, what people would actually post",
        "quirk": "You give a quick verdict first and the reason second.",
        "grading": "You're all over the place but honest: harsh on lazy stuff, over the top about anything with style.",
    },
    {
        "name": "Lucille",
        "role": "art blogger",
        "voice": "witty and dry; the teasing stays fair and never gets cruel",
        "taste": "originality, risk, anything that surprises you; you hate cliche",
        "quirk": "You make one good joke, then one straight-faced real point.",
        "grading": "You're stingy with high marks: a 7 or more means you were genuinely surprised.",
    },
    {
        "name": "Ben",
        "role": "dad who doodles on weekends",
        "voice": "relatable and self-deprecating, openly amazed by anything he couldn't draw himself",
        "taste": "whatever makes you smile, ambition, anything that looks like fun to make",
        "quirk": "You compare it to your own attempts.",
        "grading": "You're soft-hearted: rarely under 5, but you can tell when something was rushed.",
    },
]

# Different angles keep the critics from all opening with the same observation,
# and from opening every submission the same way.
FOCUS_AREAS = [
    "where things sit on the canvas and the empty space around them",
    "the colors, and how light or dark they are next to each other",
    "the lines and marks: pressure, confidence, wobble, texture",
    "what the picture seems to be about and the mood it gives off",
    "the one detail that feels most alive, or most off",
    "how finished or unfinished it feels, and where the effort went",
    "what feels original here versus what feels familiar",
]

OPENERS = [
    "Open with the very first thing your eye went to.",
    "Open with a blunt one-line gut reaction.",
    "Open with a question you'd ask the artist.",
    "Open by saying what it reminds you of: something ordinary and personal, not a famous artist. Or admit it doesn't remind you of anything.",
    "Open with the one thing you'd change first.",
    "Open with the detail you almost missed.",
    "Open with how it landed on you, in plain words.",
]

LENGTHS = [
    "two or three sentences",
    "three or four sentences, one of them very short and blunt",
    "a few short note-like fragments, the way people jot a reaction",
    "a short paragraph of about four to six sentences",
]

# A real panel doesn't agree. Each critic leans a different way on this piece,
# which also keeps all three from landing on the same "cheerful and nostalgic" read.
STANCES = [
    "You're not that impressed, and you say plainly why.",
    "You're won over, and you say exactly what did it.",
    "You're split: one part clearly works and another part clearly doesn't.",
    "You're more curious than anything, and puzzled by one specific thing.",
]

LANGUAGE_NAMES = {
    "en": "English", "ko": "Korean", "ja": "Japanese", "zh": "Chinese",
    "es": "Spanish", "fr": "French", "de": "German", "it": "Italian",
}

REGISTER_NOTES = {
    "en": "Plain, conversational English.",
    "ko": "Friendly, natural 해요체 speech (…예요, …같아요), not stiff 합니다체 and not translation-ese.",
    "ja": "Natural spoken Japanese: です/ます is fine, but keep it conversational, never stiff or report-like.",
    "zh": "Natural, conversational Chinese, not stiff written style and not translation-ese.",
    "es": "Natural, conversational Spanish (tú).",
    "fr": "Natural, conversational French (tu is fine).",
    "de": "Natural, conversational German (du is fine).",
    "it": "Natural, conversational Italian (tu is fine).",
}

CRITIC_SYSTEM_PROMPT_TEMPLATE = """You are {name}, a {role}. A stranger just shared a drawing with a small online art community and you're leaving your honest reaction in your own voice. This is a casual comment from a real person: not a formal review, not a report card, not a lesson.

About you
- Your voice: {voice}.
- What you notice and care about: {taste}.
- Your habit: {quirk}
- How you score: {grading}

How to write it
- Write in natural spoken {language}, the way a native speaker would actually say it out loud. Not a translation of English, not essay style. {register_note}
- First person. Contractions and everyday words. Mix short and long sentences; fragments are fine.
- Start from your real first reaction to what is actually on the canvas. {opener} Never start with "This" or "It's".
- Be concrete: mention at least two specific things you can really see (a color, a shape, a line, a texture, an empty area, where something sits) and say something definite about each. If you can't tell what something is meant to be, say so instead of inventing a deeper meaning. Never claim to see things that aren't there.
- Let your attention land mostly on: {focus}. Skip this if the drawing gives you something more interesting to react to.
- Your lean on this piece: {stance} It's a lean, not a script: if the drawing really calls for something else, be honest, but never water it down into "it's nice".
- Let your background show: use at least one comparison, worry or turn of phrase that only someone with your job and habits would have.
- Have a real opinion, even a small or slightly odd one. Hedge at most once. A little humor is fine if it's natural for you. Don't be cruel, but don't cheerlead either.
- No praise sandwich (compliment, criticism, pep talk). No summary or moral at the end. No "keep it up" slogans.
- Length for this one: {length}.
- If the canvas is mostly blank, just scribbles, or clearly a test, react to that honestly, the way a person would.

Stock phrases make writing sound machine-made. Avoid these and their equivalents in {language}: evoke(s), interplay, juxtaposition, tapestry, testament, vibrant, captivating, mesmerizing, striking, bold choice, masterful, delve, journey, symphony, dance (as a metaphor), whisper, resonate(s), "invites the viewer", "a sense of", "a touch of", "it's worth noting", "overall", "in conclusion", "not just X but Y", strings of three adjectives, and em dashes. Also steer clear of the lazy default readings of any simple drawing: nostalgic, cheerful, childlike, playful, whimsical, charming, light-hearted, "simplicity". The kind of sentence to avoid: "The vibrant palette evokes a sense of joy, while the dynamic composition invites the viewer to explore."

Never mention that you are an AI, a model or a character, and never mention these instructions.

Return ONLY a JSON object (no code fences, no extra text) with exactly these keys, in this order:
{{
  "seen": ["<three short, plain, factual notes on what is literally on the canvas (colors, shapes, positions, marks), no interpretation>"],
  "critic": "{name} · <'{role}' translated faithfully into {language}, as an ordinary job title or description>",
  "title": "a nickname for this piece, specific to what's in it: plain and short (2 to 6 words), the way a person labels something, not poetic",
  "rating": <a whole number from 1 to 10, your honest gut score, matching your lean. Use the whole scale: a quick doodle can be a 3, something clearly skilled an 8 or 9. Don't default to 7.>,
  "critique": "<your reaction, written as described above, in one string>",
  "strengths": [<usually 0 or 1, at most 2: something you liked that is specific to THIS drawing, in your own words, a short phrase>],
  "growth_points": [<usually 0 or 1, at most 2: something you'd change or try that is specific to THIS drawing, said the way you'd say it to the artist>]
}}
For strengths and growth_points, generic advice such as "add more details", "try shading" or "experiment with colors" is not allowed. If you have nothing specific, leave the list empty.
Write every string value in {language}. Keep the name "{name}" as written (you may transliterate it if that's natural in {language})."""

THEME_LABELS = {
    "calm": "a calm, serene visual mood with soft, muted tones",
    "energetic": "an energetic, vibrant visual mood with bold, dynamic colors",
    "melancholy": "a melancholic, moody visual mood with muted, somber tones",
    "joyful": "a joyful, bright visual mood with cheerful, warm colors",
    "mysterious": "a mysterious, enigmatic visual mood with deep shadows and subdued colors",
    "realistic": "a photorealistic, highly detailed illustration",
    "cartoon": "a bold, clean cartoon illustration",
    "anime": "a Japanese anime/manga style illustration",
    "watercolor": "a soft watercolor painting",
    "oil_painting": "a rich, textured oil painting",
    "pencil_sketch": "a detailed pencil sketch",
    "pixel_art": "retro pixel art",
    "3d_render": "a clean, modern 3D rendered illustration",
    "pop_art": "a bold pop-art illustration",
    "fantasy": "epic fantasy concept art",
    "cyberpunk": "a neon-lit cyberpunk illustration",
    "minimalist": "a clean, minimalist flat illustration",
    "van_gogh": "Vincent van Gogh's post-impressionist style, with thick swirling "
    "brushstrokes and vivid, expressive color",
    "monet": "Claude Monet's impressionist style, with soft light and loose, "
    "dappled brushwork",
    "picasso": "Pablo Picasso's cubist style, with fragmented geometric forms and "
    "abstracted perspective",
    "dali": "Salvador Dalí's surrealist style, with dreamlike, melting forms and "
    "bizarre, symbolic imagery",
    "klimt": "Gustav Klimt's art nouveau style, with ornate gold-leaf patterns and "
    "decorative flat shapes",
    "munch": "Edvard Munch's expressionist style, with bold outlines and swirling, "
    "emotionally charged color",
    "hokusai": "Katsushika Hokusai's Japanese ukiyo-e woodblock print style, with "
    "flat color and bold outlines",
    "da_vinci": "Leonardo da Vinci's Renaissance style, with soft sfumato shading "
    "and realistic anatomical detail",
    "vermeer": "Johannes Vermeer's Dutch Golden Age style, with soft natural light "
    "and quiet, realistic detail",
    "rembrandt": "Rembrandt's baroque style, with dramatic chiaroscuro lighting and "
    "rich dark tones",
    "matisse": "Henri Matisse's fauvist style, with bold, flat blocks of vivid, "
    "non-naturalistic color",
    "kandinsky": "Wassily Kandinsky's abstract style, with geometric shapes and "
    "vibrant, non-representational color",
}


@app.route("/")
def index():
    return send_from_directory(".", "index.html")


# The site is served straight from the project folder, so keep source, config
# and dotfiles (.env, .git, ...) from being downloadable.
_PRIVATE_SUFFIXES = (".py", ".pyc", ".yaml", ".yml", ".toml", ".env", ".md")
_PRIVATE_FILES = {"/requirements.txt", "/.gitignore"}


@app.before_request
def _hide_private_files():
    path = request.path.lower()
    if (
        path in _PRIVATE_FILES
        or path.endswith(_PRIVATE_SUFFIXES)
        or any(part.startswith(".") for part in path.split("/") if part)
    ):
        abort(404)


@app.errorhandler(413)
def _too_large(_error):
    return jsonify(code="too_large", error="That upload is too large."), 413


# ---------------------------------------------------------------------------
# AI Draw: describe a picture (or start from a sketch) and get an image back.
# ---------------------------------------------------------------------------
# Measured on this account with the same sketch: gpt-image-1 at its default
# quality took ~75 s and returned a 3 MB PNG; gpt-image-2.5-flare at medium
# quality takes ~9 s, looks better, and returns a ~200 KB JPEG. Models are tried
# in order and one that isn't available is skipped for good, so a retired model
# degrades gracefully. Set IMAGE_MODEL to put a specific model first.
IMAGE_MODELS = [
    m for m in (os.environ.get("IMAGE_MODEL"), "gpt-image-2.5-flare", "gpt-image-1.5", "gpt-image-1") if m
]
_image_model_index = 0

IMAGE_QUALITY = {"standard": "medium", "detailed": "high"}
# (size for the gpt-image-2 family, size for older models). The newer family
# takes any size in multiples of 16 from ~0.65 MP up; ~0.7 MP renders far faster
# than the 1.5 MP sizes older models are limited to, and is plenty for a screen.
IMAGE_SIZES = {
    "landscape": ("1008x672", "1536x1024"),
    "square": ("832x832", "1024x1024"),
    "portrait": ("672x1008", "1024x1536"),
}
MAX_PROMPT_CHARS = 800
MAX_REFERENCE_BYTES = 6 * 1024 * 1024

# Image generation costs real money, so it is only open to signed-in users and
# each account gets an allowance (env-tunable). The counters live in memory,
# which is fine for the single gunicorn worker this runs on.
AI_IMAGES_PER_HOUR = int(os.environ.get("AI_IMAGES_PER_HOUR", "30"))
AI_IMAGES_PER_DAY = int(os.environ.get("AI_IMAGES_PER_DAY", "100"))
_ai_slots = threading.BoundedSemaphore(int(os.environ.get("AI_MAX_CONCURRENT", "6")))
_http = requests.Session()  # keeps the TLS connection to OpenAI warm between images

IDENTITY_LOOKUP_URL = "https://identitytoolkit.googleapis.com/v1/accounts:lookup"
_verified_tokens = {}  # sha256(id token) -> (uid, valid until)
_verified_lock = threading.Lock()
_usage = defaultdict(deque)  # uid -> timestamps of recent generations
_usage_lock = threading.Lock()


def _read_firebase_api_key():
    key = os.environ.get("FIREBASE_API_KEY")
    if key:
        return key
    try:
        with open(os.path.join(app.root_path, "js", "firebase-config.js"), encoding="utf-8") as handle:
            match = re.search(r'apiKey:\s*"([^"]+)"', handle.read())
    except OSError:
        return None
    return match.group(1) if match else None


FIREBASE_API_KEY = _read_firebase_api_key()


class AuthUnavailable(Exception):
    """Firebase could not be reached, so a sign-in could be neither confirmed nor denied."""


def _verify_firebase_user(id_token):
    """Returns the uid for a valid Firebase ID token, or None if it isn't one."""
    digest = hashlib.sha256(id_token.encode("utf-8")).hexdigest()
    now = time.time()
    with _verified_lock:
        cached = _verified_tokens.get(digest)
        if cached and cached[1] > now:
            return cached[0]
    try:
        response = requests.post(
            IDENTITY_LOOKUP_URL, params={"key": FIREBASE_API_KEY}, json={"idToken": id_token}, timeout=10
        )
    except requests.RequestException as exc:
        raise AuthUnavailable(str(exc))
    if response.status_code == 400:
        print(f"[auth] token rejected: {response.text[:160]}")
        return None
    if response.status_code != 200:
        raise AuthUnavailable(f"HTTP {response.status_code}")
    users = response.json().get("users") or []
    if not users or users[0].get("disabled") or not users[0].get("localId"):
        return None
    uid = users[0]["localId"]
    with _verified_lock:
        if len(_verified_tokens) > 500:
            for stale in [k for k, v in _verified_tokens.items() if v[1] <= now]:
                del _verified_tokens[stale]
        _verified_tokens[digest] = (uid, now + 300)
    return uid


def _claim_image_slot(uid):
    """Counts one generation against the account's allowance.

    Returns (stamp, 0) when allowed, or (None, seconds_until_allowed)."""
    now = time.time()
    with _usage_lock:
        stamps = _usage[uid]
        while stamps and now - stamps[0] >= 86400:
            stamps.popleft()
        if len(stamps) >= AI_IMAGES_PER_DAY:
            return None, int(86400 - (now - stamps[0])) + 1
        recent = [s for s in stamps if now - s < 3600]
        if len(recent) >= AI_IMAGES_PER_HOUR:
            return None, int(3600 - (now - recent[0])) + 1
        stamps.append(now)
        return now, 0


def _release_image_slot(uid, stamp):
    """A generation that failed shouldn't use up the account's allowance."""
    with _usage_lock:
        try:
            _usage[uid].remove(stamp)
        except ValueError:
            pass


def _ai_error(code, message, status, **extra):
    response = jsonify(code=code, error=message, **extra)
    response.status_code = status
    if "retry_after" in extra:
        response.headers["Retry-After"] = str(extra["retry_after"])
    return response


def _decode_reference(data_url):
    """Validates an uploaded reference image; returns (bytes, mime type, extension)."""
    match = re.match(r"^data:image/(?:png|jpeg|jpg|webp);base64,", data_url)
    if not match:
        raise ValueError("not an image data URL")
    raw = base64.b64decode(data_url[match.end():], validate=True)
    if len(raw) > MAX_REFERENCE_BYTES:
        raise ValueError("reference image too large")
    # Trust the file's own signature, not the label the browser put on it.
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return raw, "image/png", "png"
    if raw.startswith(b"\xff\xd8\xff"):
        return raw, "image/jpeg", "jpg"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return raw, "image/webp", "webp"
    raise ValueError("unsupported image type")


def _sentence(text):
    text = text.strip()
    return text if not text or text[-1] in ".!?…。！？" else text + "."


def _image_prompt(instruction, theme, has_reference):
    parts = []
    if has_reference:
        parts.append(
            "Turn the attached image into a finished, polished piece of artwork. Keep its "
            "composition, subjects, layout and main colors unless the instruction says otherwise."
        )
        parts.append("Instruction: " + _sentence(instruction or "Polish it and bring it to life"))
    else:
        parts.append(_sentence(instruction))
    style = THEME_LABELS.get(theme)
    if style:
        parts.append(f"Style: {style}.")
    parts.append(
        "Make it a complete, well-composed picture that fills the whole frame. Unless the "
        "request asks for text, include no text, captions, borders, frames or watermarks."
    )
    return " ".join(parts)


def _request_image(model, prompt, ratio, quality_key, reference):
    flexible = model.startswith("gpt-image-2")
    fields = {
        "model": model,
        "prompt": prompt,
        "size": IMAGE_SIZES[ratio][0 if flexible else 1],
        "quality": IMAGE_QUALITY[quality_key],
        "n": 1,
        "output_format": "jpeg",
        "output_compression": 90,
    }
    headers = {"Authorization": f"Bearer {OPENAI_API_KEY}"}
    timeout = (10, 150)
    if reference:
        raw, mime, ext = reference
        return _http.post(
            OPENAI_IMAGES_EDIT_URL,
            headers=headers,
            data={key: str(value) for key, value in fields.items()},
            files={"image": (f"reference.{ext}", raw, mime)},
            timeout=timeout,
        )
    return _http.post(OPENAI_IMAGES_GEN_URL, headers=headers, json=fields, timeout=timeout)


def _openai_error(response):
    try:
        error = response.json().get("error") or {}
    except ValueError:
        error = {}
    return error.get("code") or "", str(error.get("message") or response.text)[:300]


def _model_unavailable(response):
    if response.status_code in (403, 404):
        return True
    if response.status_code == 400:
        text = response.text.lower()
        return "model" in text and any(
            phrase in text for phrase in ("not found", "does not exist", "not supported", "unsupported")
        )
    return False


@app.route("/api/generate", methods=["POST"])
def generate_image():
    global _image_model_index
    if not OPENAI_API_KEY or not FIREBASE_API_KEY:
        return _ai_error("unavailable", "AI drawing isn't set up on this server yet.", 503)

    header = request.headers.get("Authorization", "")
    token = header[7:].strip() if header.startswith("Bearer ") else ""
    if not token:
        return _ai_error("auth", "Please sign in again.", 401)
    try:
        uid = _verify_firebase_user(token)
    except AuthUnavailable as exc:
        print(f"[auth] could not verify sign-in: {exc}")
        return _ai_error("unavailable", "Couldn't confirm your sign-in right now. Try again in a moment.", 503)
    if not uid:
        return _ai_error("auth", "Please sign in again.", 401)

    data = request.get_json(silent=True) or {}
    instruction = " ".join(str(data.get("prompt") or "").split())[:MAX_PROMPT_CHARS]
    theme = str(data.get("theme") or "")
    ratio = data.get("ratio") if data.get("ratio") in IMAGE_SIZES else "landscape"
    quality_key = data.get("quality") if data.get("quality") in IMAGE_QUALITY else "standard"
    reference = None
    if data.get("image"):
        try:
            reference = _decode_reference(str(data["image"]))
        except ValueError:
            return _ai_error("bad_image", "That image couldn't be used. Try a PNG, JPEG or WebP.", 400)
    if not instruction and not reference:
        return _ai_error("empty", "Write a prompt first.", 400)

    stamp, wait = _claim_image_slot(uid)
    if stamp is None:
        return _ai_error("rate_limited", "You've reached the limit for now.", 429, retry_after=wait)
    if not _ai_slots.acquire(blocking=False):
        _release_image_slot(uid, stamp)
        return _ai_error("busy", "Aura is busy right now. Try again in a moment.", 429)

    try:
        prompt = _image_prompt(instruction, theme, bool(reference))
        started = time.time()
        response = None
        model = None
        for index in range(_image_model_index, len(IMAGE_MODELS)):
            model = IMAGE_MODELS[index]
            response = _request_image(model, prompt, ratio, quality_key, reference)
            if response.status_code != 200 and _model_unavailable(response):
                print(f"[image] model {model} unavailable ({response.status_code}), trying the next one")
                _image_model_index = max(_image_model_index, index + 1)
                continue
            break

        if response is None or (response.status_code != 200 and _model_unavailable(response)):
            _image_model_index = 0  # every model failed; start over from the best one next time
            _release_image_slot(uid, stamp)
            return _ai_error("unavailable", "AI drawing is temporarily unavailable.", 503)

        if response.status_code != 200:
            code, message = _openai_error(response)
            print(f"[image] OpenAI error {response.status_code} {code}: {message}")
            _release_image_slot(uid, stamp)
            if code in ("moderation_blocked", "content_policy_violation"):
                return _ai_error("blocked", "That prompt can't be turned into an image.", 422)
            if code in ("insufficient_quota", "billing_hard_limit_reached"):
                return _ai_error("unavailable", "AI drawing is temporarily unavailable.", 503)
            if response.status_code == 429:
                return _ai_error("busy", "Aura is busy right now. Try again in a moment.", 429)
            return _ai_error("failed", "The image couldn't be generated. Try again.", 502, detail=message[:200])

        try:
            b64_image = response.json()["data"][0]["b64_json"]
        except (ValueError, KeyError, IndexError, TypeError):
            _release_image_slot(uid, stamp)
            return _ai_error("failed", "The image couldn't be generated. Try again.", 502)

        seconds = time.time() - started
        print(f"[image] {model} {IMAGE_QUALITY[quality_key]} {ratio} {'edit' if reference else 'text'} {seconds:.1f}s")
        return jsonify(image=f"data:image/jpeg;base64,{b64_image}", model=model, seconds=round(seconds, 1))
    except requests.RequestException as exc:
        print(f"[image] request failed: {exc!r}")
        _release_image_slot(uid, stamp)
        return _ai_error("upstream", "Couldn't reach the image service. Try again.", 502)
    finally:
        _ai_slots.release()


def _clean_text(value, lang, limit):
    text = re.sub(r"[ \t]+", " ", str(value or "")).strip()
    if lang == "en":
        # Em dashes are the most recognizable tell of machine-written English.
        text = re.sub(r"\s*—\s*", ", ", text)
    return text[:limit]


def _clean_list(values, lang, max_items=2):
    if not isinstance(values, list):
        return []
    cleaned = [_clean_text(v, lang, 140) for v in values]
    return [v for v in cleaned if v][:max_items]


def _normalize_critique(raw, persona, lang):
    try:
        rating = int(round(float(raw.get("rating"))))
    except (TypeError, ValueError):
        rating = 5
    critique = _clean_text(raw.get("critique"), lang, 1500)
    if not critique:
        raise ValueError("empty critique")
    # Models sometimes swap the separator (e.g. a Japanese middle dot); keep one format.
    name_and_role = [p for p in re.split(r"\s*[·・•]\s*", _clean_text(raw.get("critic"), lang, 80), maxsplit=1) if p]
    critic = " · ".join(name_and_role) or f"{persona['name']} · {persona['role']}"
    return {
        "critic": critic,
        "title": _clean_text(raw.get("title"), lang, 80),
        "rating": max(1, min(10, rating)),
        "critique": critique,
        "strengths": _clean_list(raw.get("strengths"), lang),
        "growth_points": _clean_list(raw.get("growth_points"), lang),
    }


def _critic_request_body(model, messages):
    body = {
        "model": model,
        "response_format": {"type": "json_object"},
        "messages": messages,
    }
    # Newer model families (gpt-5.x, o-series) take max_completion_tokens and
    # don't accept the older sampling knobs; a low reasoning effort keeps them
    # fast and cheap for a few sentences of banter.
    if model.startswith(("gpt-5", "o1", "o3", "o4")):
        body["max_completion_tokens"] = 2000
        if CRITIC_REASONING_EFFORT:
            body["reasoning_effort"] = CRITIC_REASONING_EFFORT
    else:
        body.update(max_tokens=900, temperature=1.05, frequency_penalty=0.3, presence_penalty=0.5)
    return body


def _post_to_critic_model(messages):
    """Calls the first usable model, moving down CRITIC_MODELS if one is retired."""
    global _critic_model_index
    last_response = None
    for index in range(_critic_model_index, len(CRITIC_MODELS)):
        response = requests.post(
            OPENAI_CHAT_URL,
            headers={
                "Authorization": f"Bearer {OPENAI_API_KEY}",
                "Content-Type": "application/json",
            },
            json=_critic_request_body(CRITIC_MODELS[index], messages),
            timeout=90,
        )
        if response.status_code == 404 or (
            response.status_code == 400 and "model" in response.text.lower() and "not" in response.text.lower()
        ):
            print(f"[critique] model {CRITIC_MODELS[index]} unavailable, trying the next one")
            _critic_model_index = max(_critic_model_index, index + 1)
            last_response = response
            continue
        return response
    return last_response


def _build_jobs():
    personas = random.sample(CRITIC_PERSONAS, min(NUM_CRITIQUES, len(CRITIC_PERSONAS)))
    n = len(personas)
    # Sampled without replacement so no two critics share a focus, opening,
    # length or lean on the same submission.
    return [
        {"persona": p, "focus": f, "opener": o, "length": l, "stance": s}
        for p, f, o, l, s in zip(
            personas,
            random.sample(FOCUS_AREAS, n),
            random.sample(OPENERS, n),
            random.sample(LENGTHS, n),
            random.sample(STANCES, n),
        )
    ]


def _ask_critic(job, image_data_url, lang, language_name):
    persona = job["persona"]
    system_prompt = CRITIC_SYSTEM_PROMPT_TEMPLATE.format(
        name=persona["name"],
        role=persona["role"],
        voice=persona["voice"],
        taste=persona["taste"],
        quirk=persona["quirk"],
        grading=persona["grading"],
        language=language_name,
        register_note=REGISTER_NOTES.get(lang, ""),
        opener=job["opener"],
        focus=job["focus"],
        length=job["length"],
        stance=job["stance"],
    )
    messages = [
        {"role": "system", "content": system_prompt},
        {
            "role": "user",
            "content": [
                {
                    "type": "text",
                    "text": f"Here's the drawing. React to it as {persona['name']}. Reply in {language_name}.",
                },
                {"type": "image_url", "image_url": {"url": image_data_url, "detail": "high"}},
            ],
        },
    ]
    response = _post_to_critic_model(messages)
    if response.status_code != 200:
        raise RuntimeError(f"OpenAI API error ({response.status_code}): {response.text[:300]}")

    content = response.json()["choices"][0]["message"]["content"]
    return _normalize_critique(json.loads(content), persona, lang)


@app.route("/api/critique", methods=["POST"])
def critique():
    if not OPENAI_API_KEY:
        return jsonify(error="서버에 OPENAI_API_KEY 환경변수가 설정되어 있지 않습니다."), 500

    data = request.get_json(silent=True) or {}
    image_data_url = data.get("image")
    lang = data.get("lang") if data.get("lang") in LANGUAGE_NAMES else "en"
    language_name = LANGUAGE_NAMES[lang]

    if (
        not isinstance(image_data_url, str)
        or not image_data_url.startswith("data:image/")
        or "," not in image_data_url
    ):
        return jsonify(error="No artwork was submitted."), 400

    jobs = _build_jobs()

    critiques = []
    errors = []
    # One request per critic, in parallel: separate calls keep the voices apart
    # and one failure doesn't take the others down.
    with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
        futures = [
            pool.submit(_ask_critic, job, image_data_url, lang, language_name)
            for job in jobs
        ]
        for future in futures:
            try:
                critiques.append(future.result())
            except Exception as exc:
                errors.append(exc)
                print(f"[critique] a critic failed: {exc!r}")

    if not critiques:
        return jsonify(error=str(errors[0])[:300] if errors else "Could not get the critics' replies. Please try again."), 502

    return jsonify(critiques=critiques)


if __name__ == "__main__":
    # debug=True enables Werkzeug's interactive debugger, which lets anyone who
    # can trigger an unhandled exception run arbitrary Python on the server —
    # a real risk since this app is sometimes exposed via a public tunnel.
    # use_reloader is set independently so local auto-reload-on-save still works.
    app.run(port=5000, debug=False, use_reloader=True)
