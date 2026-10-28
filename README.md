# ReelMind

ReelMind is a movie discovery and recommendation project. We are building it step by step while learning backend development with Python and FastAPI.

## Current stage

**Phase 0 — Setup and foundations**

The starter backend currently has two simple endpoints:

- `GET /` — returns a welcome message.
- `GET /health` — checks that the API is running.

## Requirements

- Python 3.11 or newer
- VS Code (recommended)

## Run the backend on Windows

Open a terminal in the `ReelMind` project folder, then run these commands one at a time.

### 1. Enter the backend folder

```powershell
cd backend
```

### 2. Create a virtual environment

```powershell
python -m venv .venv
```

### 3. Activate it

```powershell
.\.venv\Scripts\Activate.ps1
```

If PowerShell blocks activation, don't change system-wide security settings. Send the exact error and we'll choose a safe alternative.

### 4. Install dependencies

```powershell
python -m pip install -r requirements.txt
```

### 5. Start the API

```powershell
uvicorn main:app --reload
```

Keep this terminal open while the server runs.

### 6. Test it in your browser

- `http://127.0.0.1:8000/` — welcome message
- `http://127.0.0.1:8000/health` — health check
- `http://127.0.0.1:8000/docs` — interactive FastAPI Swagger UI

To stop the server, focus the terminal and press `Ctrl+C`.

## Project structure

```text
ReelMind/
├── backend/
│   ├── main.py
│   └── requirements.txt
├── .gitignore
├── README.md
└── NOTES.md
```

We are intentionally keeping the project small for now. We'll add folders and tools only when we understand why they are needed.

## Learning rule

Build one small feature at a time. Run it, test it, understand errors, and then move to the next step. Never put API keys or passwords in source code or commit them to Git.
