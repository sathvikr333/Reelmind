from fastapi import FastAPI

app = FastAPI(
    title="ReelMind API",
    description="Backend API for the ReelMind movie discovery project.",
    version="0.1.0",
)


@app.get("/")
def read_root():
    return {"message": "Welcome to ReelMind!"}


@app.get("/health")
def health_check():
    return {"status": "ok"}
