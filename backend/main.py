from fastapi import FastAPI,status,HTTPException
from pydantic import BaseModel,Field
class MovieReview(BaseModel):
    movie_id: int
    rating: int = Field(ge =1,le=10)
    comment: str

class ReviewUpdate(BaseModel):
    rating:int = Field(ge=1,le=10)
    comment:str

reviews = {}
data ={
  "project": "ReelMind",
  "purpose": "Movie discovery"
}

app = FastAPI(
    title="ReelMind API",
    description="Backend API for the ReelMind movie discovery project.",
    version="0.1.0",
)


@app.get("/")
def read_root():
    return {"message": "Welcome to ReelMind!"}

@app.get("/about")
def about_reelmind():
    return data

@app.get("/movies/{movie_id}")
def get_movie(movie_id: int):
    return {"movie_id": movie_id}

@app.get("/search")
def seach_movie(query:str,limit:int = 4):
    return {"query":query,
            "limit":limit}


@app.get("/reviews/{movie_id}")
def get_review(movie_id:int):
    review= reviews.get(movie_id)
    if review is None:
        raise HTTPException(status_code=404, detail="Review not found")

    return review


            
@app.post("/reviews",status_code=status.HTTP_201_CREATED)
def create_review(review: MovieReview):
    if review.movie_id in reviews:
        raise HTTPException(status_code = 409,detail="Review already exists")
    reviews[review.movie_id] = review
    return review.model_dump()

@app.put("/reviews/{movie_id}")
def update_review(movie_id: int, review: ReviewUpdate):
    if reviews.get(movie_id) is not None:
        updated =MovieReview(
            movie_id=movie_id,
            rating = review.rating,
            comment=review.comment,
        )
        reviews[movie_id] = updated
        return updated.model_dump
    else:
        raise HTTPException(status_code=404, detail="Review not found")

@app.delete("/reviews/{movie_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_review(movie_id: int):
    if movie_id not in reviews:
        raise HTTPException(status_code=404, detail="Review not found")
    del reviews[movie_id]



@app.get("/health")
def health_check():
    return {"status": "ok"}
