from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.database import get_db

app = FastAPI(
    title="ReelMind API",
    description="Backend API for the ReelMind movie site.",
    version="0.2.0",
)

# CORS: the browser blocks a page on localhost:5173 (the React app) from
# calling an API on localhost:8000 unless the API allows that origin.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health(db: Session = Depends(get_db)):
    """Checks that the API is up AND can reach Postgres."""
    db.execute(text("SELECT 1"))
    return {"status": "ok", "database": "connected"}
