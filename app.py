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
    "collage": "a modern collage artwork (not a painting): the picture is built from "
    "distinct overlapping cut-out pieces, each with its own crisp scissor-cut or "
    "hand-torn edge and a thin shadow on the layer below. Combine torn colored paper, "
    "patterned and marbled paper, halftone-dot prints and kraft cardboard with flat "
    "bold color shapes and soft pastel gradient swooshes, and use vintage "
    "black-and-white photographic cut-outs for some of the elements. Hand-painted "
    "marks like dots, stripes and spirals, visible paper grain; surreal, graphic and "
    "handmade, like contemporary gallery collage art",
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
# quality took ~9 s and gpt-image-2.6-flare takes ~5 s, both looking better and
# returning a ~200 KB JPEG. Models are tried in order; one that doesn't exist on
# the account is skipped for good, so a retired model degrades gracefully.
# Set IMAGE_MODEL to put a specific model first.
IMAGE_MODELS = [
    m for m in (os.environ.get("IMAGE_MODEL"), "gpt-image-2.6-flare", "gpt-image-2.5-flare", "gpt-image-1.5") if m
]
# "Detailed" draws with the sunburst models: ~14 s instead of ~5 s, with visibly richer
# light, texture and background detail (same prompt, side by side). If they are missing,
# the fast models above take over. Set DETAILED_IMAGE_MODEL to put a specific one first.
DETAILED_IMAGE_MODELS = [
    m for m in (os.environ.get("DETAILED_IMAGE_MODEL"), "gpt-image-2.6-sunburst", "gpt-image-2.5-sunburst") if m
] + IMAGE_MODELS
_image_model_index = {"standard": 0, "detailed": 0}   # first model of each list that isn't known to be gone

# "high" on top of sunburst cost ~24 s for a modest gain, so both tiers ask for medium. "fast" is
# the same fast model one step lower (4.3 s instead of 5.8 s here, a little smoother). Lowering the
# step on sunburst gains almost nothing (16.5 s instead of 19 s), so "detailed" stays as it is.
IMAGE_QUALITY = {"fast": "low", "standard": "medium", "detailed": "medium"}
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

# "Split into layers": a planner model breaks the idea into a background plus a
# few separate elements, and each is drawn on its own (the elements on a
# transparent background) so they can be moved and edited as layers.
# gpt-5.6-luna finds small things and measures boxes more exactly on a picture than
# gpt-5.4-mini does (balloon box bottom 0.67 vs 0.62 where the real one is 0.67), for ~2 s more.
LAYER_PLANNER_MODELS = [
    m for m in (os.environ.get("LAYER_PLANNER_MODEL"), "gpt-5.6-luna", "gpt-5.4-mini", "gpt-4.1-mini") if m
]
_planner_index = 0
MAX_LAYER_ELEMENTS = 4

# "Smart" mode: before anything is drawn, a text model acts as an art director. It reads what
# the user typed (any language, often a few words), and for edits it looks at the picture, then
# writes the prompt the image model actually gets plus a one-line note for the user. A raw
# "고양이" gives a generic close-up; the same idea after this step gets a composed scene. The
# step may fail or time out: drawing then simply goes on with the user's own words.
# gpt-5.6-luna: ~3 s and concrete choices (gpt-5.4-mini: 1.7 s but vague "tasteful background"
# wording; gpt-5.5: 5-7 s for about the same result).
BRAIN_MODELS = [
    m for m in (os.environ.get("BRAIN_MODEL"), "gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.4-mini") if m
]
_brain_index = 0

# Image generation costs real money, so it is only open to signed-in users and
# each account gets an allowance (env-tunable). The counters live in memory,
# which is fine for the single gunicorn worker this runs on. A layered picture
# draws several images, and each one counts.
# For now there is NO limit: every number below defaults to 0, which means "off".
# To bring a limit back, set it on the server, e.g. AI_IMAGES_PER_HOUR=60,
# AI_IMAGES_PER_DAY=300. The third one counts everybody together per day, so a flood
# of new accounts can't run up the OpenAI bill however the per-account numbers are set.
AI_IMAGES_PER_HOUR = int(os.environ.get("AI_IMAGES_PER_HOUR", "0"))
AI_IMAGES_PER_DAY = int(os.environ.get("AI_IMAGES_PER_DAY", "0"))
AI_IMAGES_PER_DAY_TOTAL = int(os.environ.get("AI_IMAGES_PER_DAY_TOTAL", "0"))
# Accounts whose verified email is listed here (comma separated) skip every limit:
# the owner's own account. Set it on the server (AI_UNLIMITED_EMAILS=me@example.com),
# never in the code, because the repository is public.
AI_UNLIMITED_EMAILS = {e.strip().lower() for e in os.environ.get("AI_UNLIMITED_EMAILS", "").split(",") if e.strip()}
_ai_slots = threading.BoundedSemaphore(int(os.environ.get("AI_MAX_CONCURRENT", "6")))
_image_calls = threading.BoundedSemaphore(int(os.environ.get("AI_MAX_IMAGE_CALLS", "10")))
_http = requests.Session()  # keeps the TLS connection to OpenAI warm between images

IDENTITY_LOOKUP_URL = "https://identitytoolkit.googleapis.com/v1/accounts:lookup"
_verified_tokens = {}  # sha256(id token) -> (uid, valid until)
_verified_lock = threading.Lock()
_usage = defaultdict(deque)  # uid -> timestamps of recent generations
_usage_total = deque()       # the same, for all accounts together
_unlimited_uids = set()      # signed-in accounts that matched AI_UNLIMITED_EMAILS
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
    # Only an email the account has really proven (Google sign-in, or a confirmed link)
    # counts: anyone can type any address into an email/password sign-up.
    owner = bool(users[0].get("emailVerified")) and str(users[0].get("email") or "").lower() in AI_UNLIMITED_EMAILS
    with _usage_lock:
        (_unlimited_uids.add if owner else _unlimited_uids.discard)(uid)
    with _verified_lock:
        if len(_verified_tokens) > 500:
            for stale in [k for k, v in _verified_tokens.items() if v[1] <= now]:
                del _verified_tokens[stale]
        _verified_tokens[digest] = (uid, now + 300)
    return uid


def _claim_image_slots(uid, count=1):
    """Counts `count` generations against the account's allowance.

    Returns (stamps, 0, False) when allowed, or ([], seconds_until_allowed, capacity):
    `capacity` is True when it is the all-accounts daily cap that said no."""
    now = time.time()
    with _usage_lock:
        if uid in _unlimited_uids or not (AI_IMAGES_PER_HOUR or AI_IMAGES_PER_DAY or AI_IMAGES_PER_DAY_TOTAL):
            return [now + i * 1e-6 for i in range(count)], 0, False
        stamps = _usage[uid]
        while stamps and now - stamps[0] >= 86400:
            stamps.popleft()
        if AI_IMAGES_PER_DAY and len(stamps) + count > AI_IMAGES_PER_DAY:
            index = min(len(stamps) - 1, max(0, len(stamps) + count - AI_IMAGES_PER_DAY - 1))
            return [], int(86400 - (now - stamps[index])) + 1 if stamps else 86400, False
        recent = [s for s in stamps if now - s < 3600]
        if AI_IMAGES_PER_HOUR and len(recent) + count > AI_IMAGES_PER_HOUR:
            index = min(len(recent) - 1, max(0, len(recent) + count - AI_IMAGES_PER_HOUR - 1))
            return [], int(3600 - (now - recent[index])) + 1 if recent else 3600, False
        if AI_IMAGES_PER_DAY_TOTAL:
            while _usage_total and now - _usage_total[0] >= 86400:
                _usage_total.popleft()
            if len(_usage_total) + count > AI_IMAGES_PER_DAY_TOTAL:
                index = min(len(_usage_total) - 1, max(0, len(_usage_total) + count - AI_IMAGES_PER_DAY_TOTAL - 1))
                return [], int(86400 - (now - _usage_total[index])) + 1 if _usage_total else 86400, True
        # Distinct values, so each one can be refunded on its own.
        claimed = [now + i * 1e-6 for i in range(count)]
        stamps.extend(claimed)
        _usage_total.extend(claimed)
        return claimed, 0, False


def _release_image_slots(uid, claimed):
    """Generations that failed shouldn't use up the account's allowance."""
    with _usage_lock:
        for stamp in claimed:
            for stamps in (_usage[uid], _usage_total):
                try:
                    stamps.remove(stamp)
                except ValueError:
                    pass


def _allowance(uid):
    """What the account may still draw: {unlimited} or {left, limit, scope, reset_in}.

    `scope` is the tighter of the two per-account limits ("hour" or "day"); `reset_in` is the
    seconds until one more image is allowed (0 while some are left). With no per-account
    limit (the shared one doesn't show up in a personal counter) it is just {unlimited}."""
    if uid in _unlimited_uids or not (AI_IMAGES_PER_HOUR or AI_IMAGES_PER_DAY):
        return {"unlimited": True}
    now = time.time()
    with _usage_lock:
        stamps = _usage[uid]
        while stamps and now - stamps[0] >= 86400:
            stamps.popleft()
        recent = [s for s in stamps if now - s < 3600]
        big = 1 << 30
        left_hour = max(0, AI_IMAGES_PER_HOUR - len(recent)) if AI_IMAGES_PER_HOUR else big
        left_day = max(0, AI_IMAGES_PER_DAY - len(stamps)) if AI_IMAGES_PER_DAY else big
        if left_day < left_hour:
            left, limit, scope = left_day, AI_IMAGES_PER_DAY, "day"
            reset = int(86400 - (now - stamps[0])) + 1 if stamps and not left else 0
        else:
            left, limit, scope = left_hour, AI_IMAGES_PER_HOUR, "hour"
            reset = int(3600 - (now - recent[0])) + 1 if recent and not left else 0
    return {"unlimited": False, "left": left, "limit": limit, "scope": scope, "reset_in": reset}


def _limit_error(wait, capacity=False):
    if capacity:
        return _ai_error("capacity", "Aura has used up today's image budget. Try again later.", 429, retry_after=wait)
    return _ai_error("rate_limited", "You've reached the limit for now.", 429, retry_after=wait)


def _ai_error(code, message, status, **extra):
    response = jsonify(code=code, error=message, **extra)
    response.status_code = status
    if "retry_after" in extra:
        response.headers["Retry-After"] = str(extra["retry_after"])
    return response


def _authenticate():
    """Returns (uid, None) for a signed-in user, or (None, an error response)."""
    if not OPENAI_API_KEY or not FIREBASE_API_KEY:
        return None, _ai_error("unavailable", "AI drawing isn't set up on this server yet.", 503)
    header = request.headers.get("Authorization", "")
    token = header[7:].strip() if header.startswith("Bearer ") else ""
    if not token:
        return None, _ai_error("auth", "Please sign in again.", 401)
    try:
        uid = _verify_firebase_user(token)
    except AuthUnavailable as exc:
        print(f"[auth] could not verify sign-in: {exc}")
        return None, _ai_error("unavailable", "Couldn't confirm your sign-in right now. Try again in a moment.", 503)
    if not uid:
        return None, _ai_error("auth", "Please sign in again.", 401)
    return uid, None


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


def _add_prompt(instruction):
    """"Add to this picture": the attached picture stays as it is, only the addition is new."""
    return (
        "Edit the attached picture by ADDING to it. Keep everything that is already in the picture exactly as it "
        "is: the same composition, framing, subjects, colors, lighting, art style and every existing detail. Do "
        "not remove, move, resize, redraw or restyle anything that is already there. Only add the following, drawn "
        "in the picture's own art style, perspective and lighting so that it looks like it was always part of the "
        "scene: " + _sentence(instruction) + " Unless the request asks for text, include no text, captions, "
        "borders, frames or watermarks."
    )


def _edit_prompt(instruction):
    """Smart "add to this picture": the art director already said exactly what to change."""
    return (
        "Edit the attached picture. " + _sentence(instruction) + " Keep everything else in the picture exactly as it "
        "is: the same composition, framing, subjects, colors, lighting and art style. Do not redraw, move or restyle "
        "anything that was not mentioned. Unless the request asks for text, include no text, captions, borders, "
        "frames or watermarks."
    )


_BRAIN_NOTE = (
    '"note": one friendly sentence in the language named in the request, telling the user what you will '
    "{what}, at most 110 characters."
)
BRAIN_SYSTEM = {
    "new": (
        "You are Aura's art director. A user types an idea (in any language) for an AI image generator. Turn it into "
        'ONE excellent prompt for the image model, plus a one-line note for the user. Reply with JSON only: '
        '{"prompt": "...", "note": "..."}\n\n'
        'Rules for "prompt" (write it in English):\n'
        "- Keep every concrete thing the user asked for exactly as asked: subjects, counts, colors, positions, actions, "
        "and any words that must appear. Never drop or contradict them.\n"
        "- If the idea is short or vague, make the tasteful decisions the user would love: one clear main subject, the "
        "setting, composition and viewpoint, lighting, color palette and mood. Do not pile on unrelated objects or people.\n"
        "- If the idea is already detailed, keep all of it (translate only) and add at most small touches.\n"
        "- Respect the kind of picture asked for: a simple icon, a flat logo, a pixel sprite or a rough sketch stays "
        "simple; do not turn it into a cinematic scene.\n"
        "- A style may be requested. It is added separately, so do not restate it or contradict it (no "
        '"photorealistic" for an anime style). If none is requested, choose what suits the idea.\n'
        "- One flowing paragraph of 40 to 110 words. No lists or markdown. No text inside the picture unless the user "
        "asked for words (then quote them exactly).\n"
        "- Never write the words prompt, image, AI or camera brands.\n"
        + _BRAIN_NOTE.format(what="draw (the main subject and the mood)")
    ),
    "add": (
        "You are Aura's art director editing a picture. The user wrote an instruction (in any language) about the "
        "attached picture. Write the instruction for the image editor, plus a one-line note for the user. Reply with "
        'JSON only: {"prompt": "...", "note": "..."}\n\n'
        'Rules for "prompt" (English, one to three sentences):\n'
        "- Look at the picture. The instruction can add something, change something or remove something: do exactly "
        "that and nothing else.\n"
        "- When adding, decide where it goes (its place in the frame, its size compared with the picture, in front of "
        "or behind things) and say so, and make it match the picture's art style, perspective, lighting and colors. "
        'Be concrete, for example: "a small red fishing boat on the lake at the lower left, about a tenth of the '
        "picture's width, painted in the same soft watercolor style\".\n"
        "- When changing or removing, name exactly what changes.\n"
        "- Do not describe the parts that stay the same; the editor is told to keep them.\n"
        "- No text inside the picture unless the user asked for words.\n"
        + _BRAIN_NOTE.format(what="do")
    ),
    "layer": (
        "You are Aura's art director. The user wants to ADD one new element to the attached picture. It will be drawn "
        "on its own as a cut-out and placed on top of the picture as a new layer; the picture itself is not changed. "
        'Reply with JSON only: {"name": "...", "prompt": "...", "box": {"x": 0.0, "y": 0.0, "w": 0.0, "h": 0.0}, '
        '"note": "..."}\n\n'
        '- "name": one or two words naming the new element, written in the language named in the request.\n'
        '- "prompt" (English, 30 to 80 words): what to draw, as ONE self-contained subject, ready to be drawn alone on '
        "a transparent background: its pose, facing direction, colors and materials, and the art style, lighting "
        "direction and color palette of the attached picture so that it matches it. Do not describe the background "
        "or the rest of the picture. If the user asks for something that is not one object (a rainbow, snow, fog, "
        "sparkles, a beam of light), describe it as a single overlay that covers the area it spans, with soft "
        "see-through edges.\n"
        '- "box": where it goes, as fractions of the picture\'s width and height (x and y are the top-left corner), '
        "sized realistically for this picture (a cat on the ground is far smaller than a tree) and fully inside the "
        "frame; for an overlay, the area it covers.\n"
        "- No text inside the element unless the user asked for words.\n"
        + _BRAIN_NOTE.format(what="add and where")
    ),
    "polish": (
        "You are Aura's art director. The user attached a sketch, photo or rough picture and may have added an "
        "instruction (in any language). Write the prompt for an image model that will turn it into a finished "
        'picture, plus a one-line note for the user. Reply with JSON only: {"prompt": "...", "note": "..."}\n\n'
        'Rules for "prompt" (English, 40 to 100 words, one paragraph):\n'
        "- First say what the attached picture shows (its subjects, layout and main colors) so that they are kept. "
        "Then say what the finished picture should look like: medium, lighting, mood and level of detail.\n"
        "- Follow the user's instruction wherever it asks for a change.\n"
        "- A style may be requested. It is added separately, so do not restate it or contradict it.\n"
        "- No text inside the picture unless the user asked for words.\n"
        + _BRAIN_NOTE.format(what="make (what it is and how it will look)")
    ),
}


def _skip_brain(idea):
    """A prompt that is already long and detailed gains little from being rewritten (and the step costs
    ~2 s), so it is drawn as written."""
    return len(idea) >= 180 or len(idea.split()) >= 32


def _think(kind, idea, style_label, language, image=None):
    """The art director step: {"prompt", "note", "model"}, or None. Never raises: if the step
    fails or is slow, drawing goes on with the user's own words."""
    global _brain_index
    text = (
        f"Idea: {idea or '(none: just make it a finished picture)'}\n"
        f"Style: {style_label or 'none requested'}\n"
        f"Write the note in {language}."
    )
    content = text
    if image:
        content = [{"type": "text", "text": text}, {"type": "image_url", "image_url": {"url": image, "detail": "low"}}]
    messages = [{"role": "system", "content": BRAIN_SYSTEM[kind]}, {"role": "user", "content": content}]
    for index in range(_brain_index, len(BRAIN_MODELS)):
        model = BRAIN_MODELS[index]
        body = {"model": model, "response_format": {"type": "json_object"}, "messages": messages}
        if model.startswith(("gpt-5", "o1", "o3", "o4")):
            body.update(max_completion_tokens=1200, reasoning_effort="low")
        else:
            body.update(max_tokens=700, temperature=0.7)
        try:
            response = _http.post(
                OPENAI_CHAT_URL,
                headers={"Authorization": f"Bearer {OPENAI_API_KEY}", "Content-Type": "application/json"},
                json=body,
                timeout=(8, 20),     # slower than that and the picture is drawn from the user's own words
            )
        except requests.RequestException as exc:
            print(f"[brain] request failed: {exc!r}")
            return None
        if response.status_code != 200 and _model_missing(response):
            print(f"[brain] {model} unavailable, trying the next one")
            _brain_index = max(_brain_index, index + 1)
            continue
        if response.status_code != 200:
            print(f"[brain] {model} answered {response.status_code}")
            return None
        try:
            out = json.loads(response.json()["choices"][0]["message"]["content"])
            prompt, note = _short(out.get("prompt"), 1200), _short(out.get("note"), 160)
        except (ValueError, KeyError, IndexError, TypeError, AttributeError):
            print(f"[brain] {model} gave an unusable answer")
            return None
        if len(prompt) < 12:
            return None
        return {"prompt": prompt, "note": note, "model": model, "data": out}
    if _brain_index >= len(BRAIN_MODELS):
        _brain_index = 0
    return None


def _request_image(model, prompt, ratio, quality_key, reference=None, transparent=False):
    flexible = model.startswith("gpt-image-2")
    fields = {
        "model": model,
        "prompt": prompt,
        "size": IMAGE_SIZES[ratio][0 if flexible else 1],
        "quality": IMAGE_QUALITY[quality_key],
        "n": 1,
    }
    if transparent:
        # Cut-out elements need an alpha channel; WebP keeps them ~7x smaller than PNG.
        fields.update(output_format="webp", output_compression=85, background="transparent")
    else:
        fields.update(output_format="jpeg", output_compression=90)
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


def _model_missing(response):
    """The model is retired or not on this account (as opposed to a request problem)."""
    if response.status_code in (403, 404):
        return True
    if response.status_code == 400:
        text = response.text.lower()
        return "model" in text and ("does not exist" in text or "not found" in text)
    return False


def _model_unavailable(response):
    """This model can't take the request: missing, or it lacks a feature the request needs."""
    if _model_missing(response):
        return True
    if response.status_code == 400:
        text = response.text.lower()
        return "model" in text and ("not supported" in text or "unsupported" in text)
    return False


def _generate_with_fallback(prompt, ratio, quality_key, reference=None, transparent=False):
    """Walks the model list of the chosen quality until one answers.

    Returns (response, model); the response is the last failure if none did, or
    None if every model has been ruled out."""
    tier = "detailed" if quality_key == "detailed" else "standard"
    models = DETAILED_IMAGE_MODELS if tier == "detailed" else IMAGE_MODELS
    response = model = None
    for index in range(_image_model_index[tier], len(models)):
        model = models[index]
        with _image_calls:
            response = _request_image(model, prompt, ratio, quality_key, reference, transparent)
        if response.status_code == 200 or not _model_unavailable(response):
            return response, model
        print(f"[image] model {model} can't take this request ({response.status_code}), trying the next one")
        if _model_missing(response):
            _image_model_index[tier] = max(_image_model_index[tier], index + 1)
    if _image_model_index[tier] >= len(models):
        _image_model_index[tier] = 0  # every model failed; start over from the best one next time
    return response, model


def _image_failure(response):
    """The error to send back for an image request that didn't succeed."""
    if response is None or _model_unavailable(response):
        return _ai_error("unavailable", "AI drawing is temporarily unavailable.", 503)
    code, message = _openai_error(response)
    print(f"[image] OpenAI error {response.status_code} {code}: {message}")
    if code in ("moderation_blocked", "content_policy_violation"):
        return _ai_error("blocked", "That prompt can't be turned into an image.", 422)
    if code in ("insufficient_quota", "billing_hard_limit_reached"):
        return _ai_error("unavailable", "AI drawing is temporarily unavailable.", 503)
    if response.status_code == 429:
        return _ai_error("busy", "Aura is busy right now. Try again in a moment.", 429)
    return _ai_error("failed", "The image couldn't be generated. Try again.", 502, detail=message[:200])


def _image_b64(response):
    try:
        return response.json()["data"][0]["b64_json"]
    except (ValueError, KeyError, IndexError, TypeError):
        return None


@app.route("/api/allowance")
def ai_allowance():
    """How many images the signed-in account may still draw (for the little counter)."""
    uid, failure = _authenticate()
    if failure:
        return failure
    return jsonify(_allowance(uid))


@app.route("/api/generate", methods=["POST"])
def generate_image():
    uid, failure = _authenticate()
    if failure:
        return failure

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
    # "Add to this picture": the picture comes along and only what the prompt says is added to it.
    adding = data.get("mode") == "add"
    if adding and not reference:
        return _ai_error("bad_image", "There is no picture to add to.", 400)
    if not instruction and (adding or not reference):
        return _ai_error("empty", "Write a prompt first.", 400)

    claimed, wait, capacity = _claim_image_slots(uid, 1)
    if not claimed:
        return _limit_error(wait, capacity)
    if not _ai_slots.acquire(blocking=False):
        _release_image_slots(uid, claimed)
        return _ai_error("busy", "Aura is busy right now. Try again in a moment.", 429)

    try:
        started = time.time()
        kind = "add" if adding else "edit" if reference else "text"
        # Smart mode: an art director step first (see BRAIN_MODELS). The edits send it the picture.
        thought = None
        if data.get("smart") is True and not (kind == "text" and _skip_brain(instruction)):
            brain_image = None
            if reference:
                brain_image = f"data:{reference[1]};base64,{base64.b64encode(reference[0]).decode()}"
            thought = _think(
                "add" if adding else "polish" if reference else "new",
                instruction,
                "" if adding else THEME_LABELS.get(theme, ""),
                LANGUAGE_NAMES.get(data.get("lang"), "English"),
                brain_image,
            )
            if thought:
                print(f"[brain] {thought['model']} {time.time() - started:.1f}s")
        if adding:
            prompt = _edit_prompt(thought["prompt"]) if thought else _add_prompt(instruction)
        else:
            prompt = _image_prompt(thought["prompt"] if thought else instruction, theme, bool(reference))
            if data.get("compose") == "layers":
                prompt += LAYER_PICTURE_HINT      # the page is going to cut this picture into layers next
        response, model = _generate_with_fallback(prompt, ratio, quality_key, reference)
        if response is None or response.status_code != 200:
            _release_image_slots(uid, claimed)
            return _image_failure(response)

        b64_image = _image_b64(response)
        if not b64_image:
            _release_image_slots(uid, claimed)
            return _ai_error("failed", "The image couldn't be generated. Try again.", 502)

        seconds = time.time() - started
        print(f"[image] {model} {IMAGE_QUALITY[quality_key]} {ratio} {kind}{' smart' if thought else ''} {seconds:.1f}s")
        extra = {"note": thought["note"], "thought": thought["prompt"]} if thought else {}
        return jsonify(image=f"data:image/jpeg;base64,{b64_image}", model=model, seconds=round(seconds, 1), **extra,
                       allowance=_allowance(uid))
    except requests.RequestException as exc:
        print(f"[image] request failed: {exc!r}")
        _release_image_slots(uid, claimed)
        return _ai_error("upstream", "Couldn't reach the image service. Try again.", 502)
    finally:
        _ai_slots.release()


# ---------------------------------------------------------------------------
# AI Draw, "split into layers": a picture is cut apart into a background plus separate
# elements. The picture is the user's own, or (from a prompt) one that is drawn FIRST,
# exactly like any other picture (same art-director step, same model), and then cut apart.
# Drawing the pieces separately from a plan, as this used to, never matched in light or
# depth and came out flat and small next to a normal picture of the same idea.
# ---------------------------------------------------------------------------
# Added to the picture prompt when the picture is going to be split.
LAYER_PICTURE_HINT = (
    " Compose it so that the main subjects stand clearly apart from the scenery, each one fully visible "
    "inside the frame with some open space around it."
)

LAYER_IMAGE_PLANNER_SYSTEM ="""You split the attached picture into separate layers for a layered drawing app. Reply with JSON only. Return:
{
  "style": "<one sentence, in English, on the picture's medium, palette, lighting and mood, so that every layer can be redrawn to match it exactly>",
  "background": "<in English: what is behind and around the main subjects once they are taken away (sky, ground, walls, distant scenery). It must NOT mention any of the elements below>",
  "elements": [
    {"name": "<one or two words, written in the language named in the request>",
     "label": "<the same thing in English, one or two words>",
     "description": "<in English: ONE self-contained subject exactly as it appears in the picture: pose, facing direction, colors and key details>",
     "box": {"x": <0-1 left edge>, "y": <0-1 top edge>, "w": <0-1 width>, "h": <0-1 height>}}
  ]
}
Rules: 1 to 4 elements, listed back to front. Choose the main subjects that really are in the picture, are fully visible and clearly stand apart from the scenery: a character, animal, vehicle, building or prop. Skip anything cut off by the picture's edge or that is part of continuous scenery (trees of a forest, hills, clouds, water, ground, crowds), and never an effect or particles (light rays, falling leaves, smoke, rain, sparkles, shadows). If only one subject stands apart, return just that one. "box" is where that element is IN THE PICTURE, as fractions of the picture's width and height (x and y are the top-left corner); make it enclose the whole element tightly. If the user's notes say what to separate, follow them. No text or lettering anywhere."""


class PlanError(Exception):
    def __init__(self, code, message, status):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


def _short(value, limit):
    text = " ".join(str(value or "").split())
    return "".join(ch for ch in text if ch.isprintable())[:limit]


def _clean_plan(raw):
    if not isinstance(raw, dict):
        raise ValueError("plan is not an object")
    background = _short(raw.get("background"), 500)
    elements = []
    for item in (raw.get("elements") or [])[:12]:
        if len(elements) >= MAX_LAYER_ELEMENTS:
            break
        if not isinstance(item, dict) or not isinstance(item.get("box"), dict):
            continue
        name = _short(item.get("name"), 30)
        description = _short(item.get("description"), 400)
        try:
            x, y, w, h = (float(item["box"][key]) for key in ("x", "y", "w", "h"))
        except (KeyError, TypeError, ValueError):
            continue
        w = min(max(w, 0.06), 1.0)
        h = min(max(h, 0.06), 1.0)
        x = min(max(x, 0.0), 1.0 - w)
        y = min(max(y, 0.0), 1.0 - h)
        if name and description:
            elements.append({
                "name": name,
                "label": _short(item.get("label"), 30) or name,
                "description": description,
                "box": {"x": x, "y": y, "w": w, "h": h},
            })
    if not background or not elements:
        raise ValueError("plan is missing a background or elements")
    return {"style": _short(raw.get("style"), 300), "background": background, "elements": elements}


def _plan_layers(idea, style_label, language, image):
    """Reads the split off the picture (`image`, a data URL): the subjects, where each one is, and
    what is behind them."""
    global _planner_index
    style_text = style_label or "keep the picture's own style"
    messages = [
        {"role": "system", "content": LAYER_IMAGE_PLANNER_SYSTEM},
        {"role": "user", "content": [
            {"type": "text", "text": (
                f"Notes from the user (may be empty): {idea or 'none'}\n"
                f"Style: {style_text}\n"
                f"Write each element's \"name\" in {language}."
            )},
            {"type": "image_url", "image_url": {"url": image, "detail": "high"}},
        ]},
    ]
    response = None
    for index in range(_planner_index, len(LAYER_PLANNER_MODELS)):
        model = LAYER_PLANNER_MODELS[index]
        body = {"model": model, "response_format": {"type": "json_object"}, "messages": messages}
        if model.startswith(("gpt-5", "o1", "o3", "o4")):
            body.update(max_completion_tokens=1500, reasoning_effort="low")
        else:
            body.update(max_tokens=900, temperature=0.7)
        response = _http.post(
            OPENAI_CHAT_URL,
            headers={"Authorization": f"Bearer {OPENAI_API_KEY}", "Content-Type": "application/json"},
            json=body,
            timeout=(10, 60),
        )
        if response.status_code != 200 and _model_missing(response):
            print(f"[layers] planner {model} unavailable, trying the next one")
            _planner_index = max(_planner_index, index + 1)
            continue
        break
    if response is None or response.status_code != 200:
        if _planner_index >= len(LAYER_PLANNER_MODELS):
            _planner_index = 0
        status = response.status_code if response is not None else 0
        print(f"[layers] planner failed ({status})")
        if status == 429:
            raise PlanError("busy", "Aura is busy right now. Try again in a moment.", 429)
        raise PlanError("failed", "The scene couldn't be planned. Try again.", 502)
    try:
        return _clean_plan(json.loads(response.json()["choices"][0]["message"]["content"]))
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        print(f"[layers] unusable plan: {exc!r}")
        raise PlanError("failed", "The scene couldn't be planned. Try again.", 502)


def _layer_jobs_from_image(plan, theme):
    """(kind, prompt, ratio, transparent) for the background and each element: every layer is an
    edit of the picture.

    The background is the picture with the elements taken out; each element is that subject on
    a transparent background. The model may re-frame a subject, so the page fits each one into
    the box the planner measured on the picture rather than trusting where it was drawn."""
    style = f" Style: {THEME_LABELS[theme]}." if theme in THEME_LABELS else ""
    names = ", ".join(element["label"] for element in plan["elements"])
    jobs = [(
        "background",
        f"Edit the attached picture: remove {names} completely and paint in what would naturally be behind "
        "them, so the empty setting looks complete. Keep everything else exactly as it is: the same scenery, "
        f"composition, art style, colors and lighting.{style} No text, no watermark.",
        "landscape",
        False,
    )]
    for element in plan["elements"]:
        jobs.append((
            "element",
            f"From the attached picture keep ONLY this one subject: {_sentence(element['description'])} Keep it "
            "exactly as it is drawn there, in the same place and at the same size, with the same colors and "
            f"details, and make everything else transparent: no ground, no shadow, no scenery, no other objects.{style} "
            "If part of it is hidden behind something, complete it naturally. No text, no watermark.",
            "landscape",
            True,
        ))
    return jobs


# ---------------------------------------------------------------------------
# AI Draw, "add to this picture": ONE new element, drawn alone on a transparent background and
# handed back to be placed on top of the picture as a new layer. The picture and its layers are
# never redrawn (an edit pass used to give a whole new picture every time).
# ---------------------------------------------------------------------------
ADD_LAYER_WITH_PICTURE = (
    "Use the attached picture only as a guide for the art style, lighting and colors. Draw ONLY this new subject, "
    "which is NOT in the picture: "
)
ADD_LAYER_TAIL = (
    " Output it alone as an isolated cut-out on a transparent background (nothing from any picture may appear in "
    "the output): no ground, no shadow, no scenery, no other objects; the whole subject fully visible with a margin "
    "around it. No text, no watermark."
)
_DEFAULT_BOX = {"x": 0.3, "y": 0.3, "w": 0.4, "h": 0.4}


def _clean_box(raw):
    """A box as fractions of the picture, inside it; the middle of the picture if the model gave nonsense."""
    try:
        x, y, w, h = (float(raw[key]) for key in ("x", "y", "w", "h"))
    except (KeyError, TypeError, ValueError):
        return dict(_DEFAULT_BOX)
    w = min(max(w, 0.06), 1.0)
    h = min(max(h, 0.06), 1.0)
    return {"x": min(max(x, 0.0), 1.0 - w), "y": min(max(y, 0.0), 1.0 - h), "w": w, "h": h}


@app.route("/api/add-layer", methods=["POST"])
def add_layer():
    uid, failure = _authenticate()
    if failure:
        return failure

    data = request.get_json(silent=True) or {}
    idea = " ".join(str(data.get("prompt") or "").split())[:MAX_PROMPT_CHARS]
    quality_key = data.get("quality") if data.get("quality") in IMAGE_QUALITY else "standard"
    language = LANGUAGE_NAMES.get(data.get("lang"), "English")
    if not idea:
        return _ai_error("empty", "Write a prompt first.", 400)
    if not data.get("image"):
        return _ai_error("bad_image", "There is no picture to add to.", 400)
    try:
        reference = _decode_reference(str(data["image"]))
    except ValueError:
        return _ai_error("bad_image", "That image couldn't be used. Try a PNG, JPEG or WebP.", 400)
    try:
        aspect = min(3.0, max(0.33, float(data.get("aspect") or 1.5)))   # the picture's width / height
    except (TypeError, ValueError):
        aspect = 1.5

    claimed, wait, capacity = _claim_image_slots(uid, 1)
    if not claimed:
        return _limit_error(wait, capacity)
    if not _ai_slots.acquire(blocking=False):
        _release_image_slots(uid, claimed)
        return _ai_error("busy", "Aura is busy right now. Try again in a moment.", 429)

    try:
        started = time.time()
        picture = f"data:{reference[1]};base64,{base64.b64encode(reference[0]).decode()}"
        # Smart: the art director looks at the picture and decides what exactly to draw and where it goes.
        thought = None
        if data.get("smart") is True:
            thought = _think("layer", idea, "", language, picture)
            if thought:
                print(f"[brain] {thought['model']} {time.time() - started:.1f}s")
        info = thought["data"] if thought else {}
        description = thought["prompt"] if thought else idea
        name = _short(info.get("name"), 30) or _short(idea, 24) or "Layer"
        box = _clean_box(info.get("box"))
        shape = (box["w"] * aspect) / max(0.01, box["h"])
        ratio = "landscape" if shape > 1.25 else "portrait" if shape < 0.8 else "square"

        # First with the picture as a guide for style, light and color; if that can't be done, alone.
        response = model = None
        for guide, prefix in ((reference, ADD_LAYER_WITH_PICTURE), (None, "")):
            response, model = _generate_with_fallback(
                prefix + _sentence(description) + ADD_LAYER_TAIL, ratio, quality_key, guide, True)
            if response is not None and response.status_code == 200 and _image_b64(response):
                break
            if response is not None and _openai_error(response)[0] in ("moderation_blocked", "content_policy_violation"):
                break
        if response is None or response.status_code != 200:
            _release_image_slots(uid, claimed)
            return _image_failure(response)
        b64_image = _image_b64(response)
        if not b64_image:
            _release_image_slots(uid, claimed)
            return _ai_error("failed", "The image couldn't be generated. Try again.", 502)

        seconds = time.time() - started
        print(f"[add-layer] {model} {ratio}{' smart' if thought else ''} {seconds:.1f}s")
        extra = {"note": thought["note"], "thought": thought["prompt"]} if thought else {}
        return jsonify(
            element={"name": name, "box": box, "image": f"data:image/webp;base64,{b64_image}"},
            model=model,
            seconds=round(seconds, 1),
            allowance=_allowance(uid),
            **extra,
        )
    except requests.RequestException as exc:
        print(f"[add-layer] request failed: {exc!r}")
        _release_image_slots(uid, claimed)
        return _ai_error("upstream", "Couldn't reach the image service. Try again.", 502)
    finally:
        _ai_slots.release()


@app.route("/api/generate-layers", methods=["POST"])
def generate_layers():
    uid, failure = _authenticate()
    if failure:
        return failure

    data = request.get_json(silent=True) or {}
    idea = " ".join(str(data.get("prompt") or "").split())[:MAX_PROMPT_CHARS]
    theme = str(data.get("theme") or "")
    quality_key = data.get("quality") if data.get("quality") in IMAGE_QUALITY else "standard"
    language = LANGUAGE_NAMES.get(data.get("lang"), "English")
    # Split a picture that already exists, or (from an idea) one that is drawn first.
    reference = None
    if data.get("image"):
        try:
            reference = _decode_reference(str(data["image"]))
        except ValueError:
            return _ai_error("bad_image", "That image couldn't be used. Try a PNG, JPEG or WebP.", 400)
    if not idea and not reference:
        return _ai_error("empty", "Write a prompt first.", 400)
    own_picture = reference is not None

    # From an idea: the picture itself, a background and up to MAX_LAYER_ELEMENTS elements. The plan
    # decides how many of those it takes; hold the most it could be and hand back what isn't needed.
    claimed, wait, capacity = _claim_image_slots(uid, (0 if own_picture else 1) + 1 + MAX_LAYER_ELEMENTS)
    if not claimed:
        return _limit_error(wait, capacity)
    if not _ai_slots.acquire(blocking=False):
        _release_image_slots(uid, claimed)
        return _ai_error("busy", "Aura is busy right now. Try again in a moment.", 429)

    try:
        started = time.time()
        extra = {}
        picture_b64 = None      # the picture as drawn, when it was drawn here
        if not own_picture:
            # The picture first, the way a normal picture is made (Smart step, same model), so the
            # layers inherit its quality; then it is cut apart below.
            try:
                thought = None
                if data.get("smart") is True and not _skip_brain(idea):
                    thought = _think("new", idea, THEME_LABELS.get(theme, ""), language)
                    if thought:
                        print(f"[brain] {thought['model']} {time.time() - started:.1f}s")
                prompt = _image_prompt(thought["prompt"] if thought else idea, theme, False) + LAYER_PICTURE_HINT
                response, model = _generate_with_fallback(prompt, "landscape", quality_key)
            except requests.RequestException as exc:
                print(f"[layers] picture request failed: {exc!r}")
                _release_image_slots(uid, claimed)
                return _ai_error("upstream", "Couldn't reach the image service. Try again.", 502)
            if response is None or response.status_code != 200:
                _release_image_slots(uid, claimed)
                return _image_failure(response)
            picture_b64 = _image_b64(response)
            if not picture_b64:
                _release_image_slots(uid, claimed)
                return _ai_error("failed", "The image couldn't be generated. Try again.", 502)
            reference = (base64.b64decode(picture_b64), "image/jpeg", "jpg")
            if thought:
                extra = {"note": thought["note"], "thought": thought["prompt"]}
            picture_slot, claimed = claimed[0], claimed[1:]
        pristine = f"data:{reference[1]};base64,{base64.b64encode(reference[0]).decode()}"

        def plain_picture():
            """The split didn't work out, but the picture itself did: hand that back instead of nothing."""
            return jsonify(layers=False, image=pristine, model=model, seconds=round(time.time() - started, 1),
                           allowance=_allowance(uid), **extra)

        try:
            # In the style asked for, if the picture is the user's own (it is restyled); a picture that
            # was drawn here already carries its style.
            plan = _plan_layers(idea, THEME_LABELS.get(theme, "") if own_picture else "", language, pristine)
        except (PlanError, requests.RequestException) as exc:
            print(f"[layers] planning failed: {exc!r}")
            _release_image_slots(uid, claimed)
            if not own_picture:
                return plain_picture()
            if isinstance(exc, PlanError):
                return _ai_error(exc.code, exc.message, exc.status)
            return _ai_error("upstream", "Couldn't reach the image service. Try again.", 502)
        planned = time.time() - started

        needed = 1 + len(plan["elements"])
        _release_image_slots(uid, claimed[needed:])
        claimed = claimed[:needed]
        jobs = _layer_jobs_from_image(plan, theme if own_picture else "")

        def draw(job):
            _kind, prompt, ratio, transparent = job
            for attempt in range(2):
                try:
                    response, model = _generate_with_fallback(prompt, ratio, quality_key, reference, transparent)
                except requests.RequestException as exc:
                    print(f"[layers] image request failed: {exc!r}")
                    response, model = None, None
                if response is not None and response.status_code in (429, 500, 502, 503) and attempt == 0:
                    time.sleep(1.5)  # a short burst of parallel images can brush the rate limit
                    continue
                return response, model
            return None, None

        with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
            outcomes = list(pool.map(draw, jobs))

        background_response, model = outcomes[0]
        if background_response is None or background_response.status_code != 200 or not _image_b64(background_response):
            _release_image_slots(uid, claimed)
            if not own_picture:
                return plain_picture()
            if background_response is not None and background_response.status_code == 200:
                return _ai_error("failed", "The image couldn't be generated. Try again.", 502)
            return _image_failure(background_response)

        elements, refund = [], []
        for stamp, element, (response, _model) in zip(claimed[1:], plan["elements"], outcomes[1:]):
            b64_image = _image_b64(response) if response is not None and response.status_code == 200 else None
            if b64_image:
                elements.append({
                    "name": element["name"],
                    "box": element["box"],
                    "image": f"data:image/webp;base64,{b64_image}",
                })
            else:
                refund.append(stamp)
        _release_image_slots(uid, refund)
        if not elements:
            _release_image_slots(uid, claimed)
            if not own_picture:
                return plain_picture()
            return _ai_error("failed", "The layers couldn't be generated. Try again.", 502)

        seconds = time.time() - started
        print(f"[layers] {model} {IMAGE_QUALITY[quality_key]} {'from your picture ' if own_picture else 'picture first '}"
              f"plan {planned:.1f}s total {seconds:.1f}s elements {len(elements)}/{len(plan['elements'])}")
        return jsonify(
            layers=True,
            # The picture as it was drawn (or given): shown as is until a layer is hidden or moved.
            original=pristine,
            background={"image": f"data:image/jpeg;base64,{_image_b64(background_response)}"},
            elements=elements,
            model=model,
            seconds=round(seconds, 1),
            allowance=_allowance(uid),
            **extra,
        )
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
