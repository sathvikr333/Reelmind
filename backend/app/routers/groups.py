"""Groups: membership, roles, invitations, and the films a group shares.

Permissions live in app/group_rules.py. What outsiders see of a PUBLIC group
is its card (name, description, cover, size); films, members and activity
are for members only. A PRIVATE group doesn't exist for outsiders (404).
"""

from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import and_, case, delete, exists, func, or_, select, true, tuple_
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, aliased

from app import flags, idempotency, pagination, ratelimit, rls
from app.database import get_db
from app.deps import get_current_user
from app.errors import ApiError
from app.group_rules import RANK, add_member, has_invitation, membership, not_found
from app.models import (
    Connection,
    Group,
    GroupBan,
    GroupEvent,
    GroupInvitation,
    GroupMember,
    GroupMovie,
    GroupMovieVote,
    Movie,
    Rating,
    Review,
    User,
)
from app.notifications import forget, notify
from app.people import find_person_locked, pair
from app.privacy import blocked, not_blocked, visible
from app.routers.movies import escape_like
from app.routers.reviews import CLICKS, require_movie
from app.schemas import (
    GroupEdit,
    GroupEventOut,
    GroupFeed,
    GroupIn,
    GroupInviteOut,
    GroupMovieIn,
    GroupMovieOut,
    GroupMoviePage,
    GroupOut,
    GroupPage,
    MemberOpinion,
    MemberOut,
    MovieBrief,
    PersonOut,
    RoleEdit,
    SentInviteOut,
    UsernameIn,
    VoteIn,
)

router = APIRouter(tags=["groups"], dependencies=[Depends(flags.require("groups"))])

CREATE = ratelimit.Limit("group_create:user", 10, 24 * 60 * 60)
INVITE = ratelimit.Limit("group_invite:user", 100, 24 * 60 * 60)
JOIN = ratelimit.Limit("group_join:user", 30, 60 * 60)
SHARE = ratelimit.Limit("group_share:user", 200, 60 * 60)
# Announcing is stricter than sharing: every announcement writes one row for
# each of up to 200 members. Above this, films are still added, quietly.
ANNOUNCE = ratelimit.Limit("group_announce:user", 20, 60 * 60)

# ---------- group cards ----------


def group_query(user: User):
    """Groups with everything their card shows, in one query for any number."""
    members = select(func.count()).select_from(GroupMember).where(GroupMember.group_id == Group.id).scalar_subquery()
    mine = aliased(GroupMember)
    # Aliased: the invitations page joins the same table to this query.
    invitation = aliased(GroupInvitation)
    invited = exists().where(invitation.group_id == Group.id, invitation.invitee_id == user.id)
    return (
        select(Group, func.coalesce(Movie.backdrop_path, Movie.poster_path), members, mine.role, invited)
        .outerjoin(Movie, Movie.id == Group.cover_movie_id)
        .outerjoin(mine, and_(mine.group_id == Group.id, mine.user_id == user.id))
    )


def card(row) -> GroupOut:
    group, cover, members, role, invited = row[:5]
    return GroupOut(
        id=group.id,
        name=group.name,
        description=group.description,
        visibility=group.visibility,
        cover_path=cover,
        cover_movie_id=group.cover_movie_id,
        member_count=members,
        my_role=role,
        invited=invited,
        created_at=group.created_at,
    )


def one_card(db: Session, group_id: int, user: User) -> GroupOut:
    row = db.execute(group_query(user).where(Group.id == group_id).execution_options(populate_existing=True)).first()
    if row is None:
        raise not_found()
    out = card(row)
    if out.visibility == "private" and out.my_role is None and not out.invited:
        raise not_found()
    return out


@router.get("/groups", response_model=list[GroupOut])
def my_groups(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    in_it = exists().where(GroupMember.group_id == Group.id, GroupMember.user_id == user.id)
    return [card(row) for row in db.execute(group_query(user).where(in_it).order_by(func.lower(Group.name), Group.id))]


@router.get("/groups/discover", response_model=GroupPage)
def discover_groups(
    q: str | None = Query(None, max_length=60),
    limit: int = Query(20, ge=1, le=50),
    cursor: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Public groups you're not in yet, newest first."""
    in_it = exists().where(GroupMember.group_id == Group.id, GroupMember.user_id == user.id)
    owner = aliased(GroupMember)
    owner_blocked = exists().where(owner.group_id == Group.id, owner.role == "owner", blocked(user.id, owner.user_id))
    stmt = group_query(user).where(Group.visibility == "public", ~in_it, ~owner_blocked)
    if q and q.strip():
        stmt = stmt.where(Group.name.ilike(f"%{escape_like(q.strip())}%", escape="\\"))
    if cursor:
        created, group_id = pagination.decode(cursor, datetime, int)
        stmt = stmt.where(tuple_(Group.created_at, Group.id) < tuple_(created, group_id))
    rows = db.execute(stmt.order_by(Group.created_at.desc(), Group.id.desc()).limit(limit + 1)).all()
    more = len(rows) > limit
    rows = rows[:limit]
    return GroupPage(
        items=[card(row) for row in rows],
        next_cursor=pagination.encode(rows[-1][0].created_at, rows[-1][0].id) if more else None,
    )


@router.post(
    "/groups",
    response_model=GroupOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rls.trusted)],
)
def create_group(
    body: GroupIn,
    key: idempotency.Key = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ratelimit.enforce(db, CREATE, user.id)
    if body.cover_movie_id is not None:
        require_movie(db, body.cover_movie_id)

    def create() -> int:
        group = Group(
            name=body.name,
            description=body.description or None,
            visibility=body.visibility,
            cover_movie_id=body.cover_movie_id,
        )
        db.add(group)
        db.flush()
        add_member(db, group, user, "owner")
        db.flush()
        return group.id

    group_id = idempotency.once(db, user.id, key, "group", body, create)
    db.commit()
    return one_card(db, group_id, user)


@router.get("/groups/{group_id}", response_model=GroupOut)
def read_group(group_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return one_card(db, group_id, user)


@router.patch("/groups/{group_id}", response_model=GroupOut)
def edit_group(group_id: int, body: GroupEdit, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    group, me = membership(db, group_id, user, "admin", lock=True)
    if "visibility" in body.model_fields_set and body.visibility != group.visibility and me.role != "owner":
        # Going public shows everything written in private to anyone who joins.
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the owner can make a group public or private.")
    if "cover_movie_id" in body.model_fields_set and body.cover_movie_id is not None:
        require_movie(db, body.cover_movie_id)
    for field in body.model_fields_set:
        value = getattr(body, field)
        setattr(group, field, (value or None) if field == "description" else value)
    db.commit()
    return one_card(db, group_id, user)


@router.delete("/groups/{group_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_group(group_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    group, _ = membership(db, group_id, user, "owner", lock=True)
    db.delete(group)  # members, films, votes and activity go with it (CASCADE)
    db.commit()


# ---------- members ----------


@router.get("/groups/{group_id}/members", response_model=list[MemberOut])
def list_members(group_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Everyone, even someone you blocked: you should know who reads along."""
    membership(db, group_id, user)
    rank = case((GroupMember.role == "owner", 0), (GroupMember.role == "admin", 1), else_=2)
    rows = db.execute(
        select(GroupMember, User)
        .join(User, User.id == GroupMember.user_id)
        .where(GroupMember.group_id == group_id)
        .order_by(rank, GroupMember.joined_at, User.id)
    )
    return [MemberOut(person=PersonOut.of(person), role=m.role, joined_at=m.joined_at) for m, person in rows]


@router.post("/groups/{group_id}/join", response_model=GroupOut)
def join_group(group_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Join a public group, or accept your invitation to any group."""
    group = db.scalar(select(Group).where(Group.id == group_id).with_for_update())
    invited = group is not None and has_invitation(db, group_id, user.id)
    if group is None or (group.visibility == "private" and not invited):
        if group is not None and db.get(GroupMember, (group_id, user.id)):
            return one_card(db, group_id, user)  # already in: a repeated click
        raise not_found()
    if db.get(GroupMember, (group_id, user.id)) is None:
        owner = select(GroupMember.user_id).where(GroupMember.group_id == group_id, GroupMember.role == "owner")
        if not invited and db.scalar(select(blocked(user.id, owner.scalar_subquery()))):
            raise not_found()  # the list of public groups hides it from them too
        ban = db.get(GroupBan, (group_id, user.id))
        if ban and not invited:
            raise ApiError(
                status.HTTP_403_FORBIDDEN, "You were removed from this group. An admin can invite you back.", "removed"
            )
        if ratelimit.hit(db, JOIN, str(user.id)) > JOIN.max_hits:
            db.commit()
            raise ratelimit.too_many(JOIN)
        # In this order, and while the invitation still exists: it allows ending
        # the ban, and somebody banned can't be added (row-level security).
        if ban:
            db.delete(ban)
            db.flush()
        add_member(db, group, user)
        db.flush()
    db.execute(
        delete(GroupInvitation).where(GroupInvitation.group_id == group_id, GroupInvitation.invitee_id == user.id)
    )
    db.commit()
    return one_card(db, group_id, user)


def end_invitations_by(db: Session, group_id: int, user_id: int) -> None:
    """An invitation is only as good as the admin behind it."""
    db.execute(
        delete(GroupInvitation).where(GroupInvitation.group_id == group_id, GroupInvitation.inviter_id == user_id)
    )


def drop_member(db: Session, group: Group, member: GroupMember) -> None:
    """The caller holds the group lock and commits."""
    db.add(GroupEvent(group_id=group.id, actor_id=member.user_id, kind="left"))
    forget(db, member.user_id, group_id=group.id)
    # Their votes stop counting; what they recommended stays.
    films = select(GroupMovie.id).where(GroupMovie.group_id == group.id)
    db.execute(
        delete(GroupMovieVote).where(GroupMovieVote.user_id == member.user_id, GroupMovieVote.group_movie_id.in_(films))
    )
    end_invitations_by(db, group.id, member.user_id)
    db.delete(member)


@router.post("/groups/{group_id}/leave", status_code=status.HTTP_204_NO_CONTENT)
def leave_group(group_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    group, me = membership(db, group_id, user, lock=True)
    if me.role == "owner":
        raise ApiError(
            status.HTTP_409_CONFLICT, "Make someone else the owner first, or delete the group.", "owner_must_stay"
        )
    drop_member(db, group, me)
    db.commit()


def other_member(db: Session, group_id: int, username: str) -> GroupMember:
    member = db.scalar(
        select(GroupMember)
        .join(User, User.id == GroupMember.user_id)
        .where(GroupMember.group_id == group_id, func.lower(User.username) == username.lower())
    )
    if member is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "They aren't in this group.")
    return member


@router.delete("/groups/{group_id}/members/{username}", status_code=status.HTTP_204_NO_CONTENT)
def remove_member(group_id: int, username: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Admins remove members; only the owner removes admins."""
    group, me = membership(db, group_id, user, "admin", lock=True)
    member = other_member(db, group_id, username)
    if RANK[member.role] >= RANK[me.role]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only remove people with a lower role than yours.")
    drop_member(db, group, member)
    # Otherwise they could walk straight back into a public group.
    db.execute(insert(GroupBan).values(group_id=group_id, user_id=member.user_id).on_conflict_do_nothing())
    db.commit()


@router.patch("/groups/{group_id}/members/{username}", response_model=MemberOut)
def change_role(
    group_id: int,
    username: str,
    body: RoleEdit,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    membership(db, group_id, user, "owner", lock=True)
    member = other_member(db, group_id, username)
    if member.role == "owner":
        raise HTTPException(status.HTTP_409_CONFLICT, "Transfer the group to change its owner.")
    member.role = body.role
    if body.role == "member":
        end_invitations_by(db, group_id, member.user_id)
    db.commit()
    return MemberOut(person=PersonOut.of(db.get(User, member.user_id)), role=member.role, joined_at=member.joined_at)


@router.post("/groups/{group_id}/transfer", response_model=GroupOut, dependencies=[Depends(rls.trusted)])
def transfer_group(
    group_id: int, body: UsernameIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    """Make another member the owner; you become an admin."""
    _, me = membership(db, group_id, user, "owner", lock=True)
    member = other_member(db, group_id, body.username)
    if member.user_id != user.id:
        me.role = "admin"
        db.flush()  # first: the database allows only one owner at a time
        member.role = "owner"
        db.commit()
    return one_card(db, group_id, user)


# ---------- invitations ----------


@router.get("/me/group-invitations", response_model=list[GroupInviteOut])
def my_invitations(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    inviter = aliased(User)
    rows = db.execute(
        group_query(user)
        .add_columns(GroupInvitation, inviter)
        .join(GroupInvitation, and_(GroupInvitation.group_id == Group.id, GroupInvitation.invitee_id == user.id))
        .join(inviter, inviter.id == GroupInvitation.inviter_id)
        .order_by(GroupInvitation.created_at.desc())
    )
    return [
        GroupInviteOut(group=card(row), invited_by=PersonOut.of(row[6]), created_at=row[5].created_at) for row in rows
    ]


@router.delete("/me/group-invitations/{group_id}", status_code=status.HTTP_204_NO_CONTENT)
def decline_invitation(group_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    db.execute(
        delete(GroupInvitation).where(GroupInvitation.group_id == group_id, GroupInvitation.invitee_id == user.id)
    )
    if db.get(GroupMember, (group_id, user.id)) is None:
        forget(db, user.id, group_id=group_id)
    db.commit()


@router.get("/groups/{group_id}/invitations", response_model=list[SentInviteOut])
def group_invitations(group_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    membership(db, group_id, user, "admin")
    invitee, inviter = aliased(User), aliased(User)
    rows = db.execute(
        select(GroupInvitation, invitee, inviter)
        .join(invitee, invitee.id == GroupInvitation.invitee_id)
        .join(inviter, inviter.id == GroupInvitation.inviter_id)
        .where(GroupInvitation.group_id == group_id)
        .order_by(GroupInvitation.created_at.desc())
    )
    return [
        SentInviteOut(person=PersonOut.of(to), invited_by=PersonOut.of(by), created_at=i.created_at)
        for i, to, by in rows
    ]


@router.post("/groups/{group_id}/invitations", status_code=status.HTTP_204_NO_CONTENT)
def invite(group_id: int, body: UsernameIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Admins invite their own connections. Inviting twice changes nothing."""
    membership(db, group_id, user, "admin", lock=True)
    other = find_person_locked(db, user, body.username)
    link = db.get(Connection, pair(user.id, other.id)) if other.id != user.id else None
    if link is None or link.status != "accepted":
        raise ApiError(status.HTTP_403_FORBIDDEN, "You can only invite your connections.", "not_connected")
    if other.invite_from == "nobody":
        raise ApiError(status.HTTP_403_FORBIDDEN, "They don't accept group invitations.", "cannot_invite")
    if db.get(GroupMember, (group_id, other.id)):
        raise HTTPException(status.HTTP_409_CONFLICT, "They're already in this group.")
    if ratelimit.hit(db, INVITE, str(user.id)) > INVITE.max_hits:
        db.commit()
        raise ratelimit.too_many(INVITE)
    new = db.scalar(
        insert(GroupInvitation)
        .values(group_id=group_id, invitee_id=other.id, inviter_id=user.id)
        .on_conflict_do_nothing()
        .returning(GroupInvitation.invitee_id)
    )
    if new:
        notify(db, [other.id], "group_invite", user, group_id=group_id)
    db.commit()


@router.delete("/groups/{group_id}/invitations/{username}", status_code=status.HTTP_204_NO_CONTENT)
def withdraw_invitation(
    group_id: int, username: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    membership(db, group_id, user, "admin")
    invitee_id = db.scalar(select(User.id).where(func.lower(User.username) == username.lower()))
    gone = db.scalar(
        delete(GroupInvitation)
        .where(GroupInvitation.group_id == group_id, GroupInvitation.invitee_id == invitee_id)
        .returning(GroupInvitation.invitee_id)
    )
    if gone:
        forget(db, gone, group_id=group_id)
    db.commit()


# ---------- shared films ----------


def film_query(user: User):
    """Films of a group with votes, my vote, who added them, and the members'
    average rating. One query per page."""
    votes = (
        select(
            GroupMovieVote.group_movie_id.label("film"),
            func.count().filter(GroupMovieVote.value == 1).label("likes"),
            func.count().filter(GroupMovieVote.value == -1).label("dislikes"),
            func.max(GroupMovieVote.value).filter(GroupMovieVote.user_id == user.id).label("mine"),
        )
        .where(GroupMovieVote.group_movie_id == GroupMovie.id)
        .group_by(GroupMovieVote.group_movie_id)
        .lateral()
    )
    # The members' own ratings, only as far as each one shares them with you.
    ratings = (
        select(func.avg(Rating.rating).label("average"), func.count().label("n"))
        .select_from(GroupMember)
        .join(User, User.id == GroupMember.user_id)
        .join(Rating, and_(Rating.user_id == GroupMember.user_id, Rating.movie_id == GroupMovie.movie_id))
        .where(GroupMember.group_id == GroupMovie.group_id, visible(user.id, "ratings"))
        .lateral()
    )
    adder = aliased(User)
    return (
        select(GroupMovie, Movie, adder, votes.c.likes, votes.c.dislikes, votes.c.mine, ratings.c.average, ratings.c.n)
        .join(Movie, Movie.id == GroupMovie.movie_id)
        .outerjoin(adder, and_(adder.id == GroupMovie.added_by, not_blocked(user.id, adder.id)))
        .outerjoin(votes, votes.c.film == GroupMovie.id)
        .join(ratings, true())
    )


def film_out(row, user: User) -> GroupMovieOut:
    film, movie, adder, likes, dislikes, mine, average, n = row
    return GroupMovieOut(
        id=film.id,
        movie=MovieBrief.model_validate(movie),
        added_by=PersonOut.of(adder) if adder else None,
        mine=film.added_by == user.id,
        note=film.note if adder else None,  # a blocked person's words stay hidden too
        recommended=film.recommended,
        on_watchlist=film.on_watchlist,
        likes=likes or 0,
        dislikes=dislikes or 0,
        my_vote={1: "like", -1: "dislike"}.get(mine),
        member_rating_avg=round(float(average), 1) if average is not None else None,
        member_rating_count=n,
        created_at=film.created_at,
    )


def one_film(db: Session, group_id: int, movie_id: int, user: User) -> GroupMovieOut:
    row = db.execute(
        film_query(user)
        .where(GroupMovie.group_id == group_id, GroupMovie.movie_id == movie_id)
        .execution_options(populate_existing=True)
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That film isn't in this group.")
    return film_out(row, user)


@router.get("/groups/{group_id}/movies", response_model=GroupMoviePage)
def list_films(
    group_id: int,
    view: Literal["recommended", "watchlist"] = "recommended",
    limit: int = Query(20, ge=1, le=50),
    cursor: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    membership(db, group_id, user)
    shown = GroupMovie.recommended if view == "recommended" else GroupMovie.on_watchlist
    stmt = film_query(user).where(GroupMovie.group_id == group_id, shown)
    if cursor:
        created, film_id = pagination.decode(cursor, datetime, int)
        stmt = stmt.where(tuple_(GroupMovie.created_at, GroupMovie.id) < tuple_(created, film_id))
    rows = db.execute(stmt.order_by(GroupMovie.created_at.desc(), GroupMovie.id.desc()).limit(limit + 1)).all()
    more = len(rows) > limit
    rows = rows[:limit]
    return GroupMoviePage(
        items=[film_out(row, user) for row in rows],
        next_cursor=pagination.encode(rows[-1][0].created_at, rows[-1][0].id) if more else None,
    )


@router.put("/groups/{group_id}/movies/{movie_id}", response_model=GroupMovieOut)
def share_film(
    group_id: int,
    movie_id: int,
    body: GroupMovieIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Recommend a film and/or put it on the shared watchlist.

    If it is already here, only what you send changes: any member may use the
    watchlist, but the recommendation and its note belong to whoever wrote
    them (or an admin). Repeating a request changes nothing."""
    # Locked: two members sharing the same film at once take turns, and the
    # second finds the first one's row.
    _, me = membership(db, group_id, user, lock=True)
    movie = require_movie(db, movie_id)
    if ratelimit.hit(db, SHARE, str(user.id)) > SHARE.max_hits:
        db.commit()
        raise ratelimit.too_many(SHARE)
    film = db.scalar(select(GroupMovie).where(GroupMovie.group_id == group_id, GroupMovie.movie_id == movie_id))
    if film is None and body.on_watchlist is False and not body.recommended:
        # "Take it off the watchlist", sent twice: it is off already. Without
        # this the second one would read as "recommend it".
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That film isn't in this group.")
    was_recommended = film is not None and film.recommended
    was_listed = film is not None and film.on_watchlist
    if film is None:
        film = GroupMovie(
            group_id=group_id,
            movie_id=movie_id,
            added_by=user.id,
            note=body.note or None,
            recommended=body.recommended if body.recommended is not None else not body.on_watchlist,
            on_watchlist=bool(body.on_watchlist),
        )
        if not film.recommended and not film.on_watchlist:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Recommend the film or add it to the watchlist.")
        db.add(film)
    else:
        may_edit = film.added_by == user.id or RANK[me.role] >= RANK["admin"]
        if body.recommended and not film.recommended:
            # It was only on the watchlist: the recommendation is now yours.
            film.recommended, film.added_by, film.note = True, user.id, body.note or None
        elif (body.note is not None and (body.note or None) != film.note) or (
            body.recommended is False and film.recommended
        ):
            if not may_edit:
                raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the person who recommended it can change that.")
            film.note = film.note if body.note is None else body.note or None
            film.recommended = film.recommended if body.recommended is None else body.recommended
        if body.on_watchlist is not None:
            film.on_watchlist = body.on_watchlist
    db.flush()
    everyone = select(GroupMember.user_id).where(GroupMember.group_id == group_id)
    news = "recommended" if film.recommended and not was_recommended else None
    news = news or ("watchlisted" if film.on_watchlist and not was_listed else None)
    # Taking a film off and putting it back isn't news: tell people once.
    told = select(GroupEvent.id).where(
        GroupEvent.group_id == group_id,
        GroupEvent.movie_id == movie_id,
        GroupEvent.kind == news,
        GroupEvent.created_at > func.now() - timedelta(days=30),
    )
    if news and db.scalar(told.limit(1)):
        news = None
    quiet = bool(news) and ratelimit.hit(db, ANNOUNCE, f"{user.id}:{group_id}") > ANNOUNCE.max_hits
    if quiet:
        everyone = []
    if news == "recommended":
        db.add(GroupEvent(group_id=group_id, actor_id=user.id, kind="recommended", movie_id=movie.id))
        notify(db, everyone, "group_recommendation", user, group_id=group_id, movie_id=movie.id)
    elif news == "watchlisted":
        db.add(GroupEvent(group_id=group_id, actor_id=user.id, kind="watchlisted", movie_id=movie.id))
        notify(db, everyone, "group_activity", user, group_id=group_id, movie_id=movie.id)
    if not film.recommended and not film.on_watchlist:
        # Off the watchlist and not recommended: nothing keeps it here. The
        # answer still describes it, with both switches off.
        gone = one_film(db, group_id, movie_id, user)
        db.delete(film)
        db.commit()
        return gone
    db.commit()
    return one_film(db, group_id, movie_id, user)


@router.delete("/groups/{group_id}/movies/{movie_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_film(group_id: int, movie_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """The person who added it, or an admin."""
    _, me = membership(db, group_id, user, lock=True)
    film = db.scalar(select(GroupMovie).where(GroupMovie.group_id == group_id, GroupMovie.movie_id == movie_id))
    if film is None:
        return
    if film.added_by != user.id and RANK[me.role] < RANK["admin"]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the person who added it, or an admin, can remove it.")
    db.delete(film)
    db.commit()


def shared_film_id(db: Session, group_id: int, movie_id: int) -> int:
    film_id = db.scalar(select(GroupMovie.id).where(GroupMovie.group_id == group_id, GroupMovie.movie_id == movie_id))
    if film_id is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That film isn't in this group.")
    return film_id


@router.put("/groups/{group_id}/movies/{movie_id}/vote", response_model=GroupMovieOut)
def vote(
    group_id: int,
    movie_id: int,
    body: VoteIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ratelimit.enforce(db, CLICKS, user.id)
    membership(db, group_id, user, lock=True)  # locked: they may be being removed right now
    stmt = insert(GroupMovieVote).values(
        group_movie_id=shared_film_id(db, group_id, movie_id),
        user_id=user.id,
        value=1 if body.value == "like" else -1,
    )
    db.execute(
        stmt.on_conflict_do_update(index_elements=["group_movie_id", "user_id"], set_={"value": stmt.excluded.value})
    )
    db.commit()
    return one_film(db, group_id, movie_id, user)


@router.delete("/groups/{group_id}/movies/{movie_id}/vote", response_model=GroupMovieOut)
def unvote(group_id: int, movie_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ratelimit.enforce(db, CLICKS, user.id)
    membership(db, group_id, user)
    film_id = shared_film_id(db, group_id, movie_id)
    db.execute(
        delete(GroupMovieVote).where(GroupMovieVote.group_movie_id == film_id, GroupMovieVote.user_id == user.id)
    )
    db.commit()
    return one_film(db, group_id, movie_id, user)


@router.get("/groups/{group_id}/movies/{movie_id}/opinions", response_model=list[MemberOpinion])
def member_opinions(
    group_id: int, movie_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    """What the members thought: their existing ReelMind ratings and reviews,
    each only if its owner's privacy settings show it to you."""
    membership(db, group_id, user)
    shared_film_id(db, group_id, movie_id)
    rows = db.execute(
        select(User, Rating.rating, Review.body, Review.has_spoilers)
        .join(GroupMember, GroupMember.user_id == User.id)
        .outerjoin(Rating, and_(Rating.user_id == User.id, Rating.movie_id == movie_id, visible(user.id, "ratings")))
        .outerjoin(Review, and_(Review.user_id == User.id, Review.movie_id == movie_id, visible(user.id, "reviews")))
        .where(GroupMember.group_id == group_id, or_(Rating.id.is_not(None), Review.id.is_not(None)))
        .order_by(func.lower(User.username))
    )
    return [
        MemberOpinion(person=PersonOut.of(person), rating=rating, review=review, has_spoilers=bool(spoilers))
        for person, rating, review, spoilers in rows
    ]


# ---------- activity ----------


@router.get("/groups/{group_id}/feed", response_model=GroupFeed)
def feed(
    group_id: int,
    limit: int = Query(30, ge=1, le=100),
    cursor: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """What happened in the group, newest first."""
    membership(db, group_id, user)
    stmt = (
        select(GroupEvent, User, Movie)
        .join(User, User.id == GroupEvent.actor_id)
        .outerjoin(Movie, Movie.id == GroupEvent.movie_id)
        .where(GroupEvent.group_id == group_id, not_blocked(user.id, GroupEvent.actor_id))
    )
    if cursor:
        (before,) = pagination.decode(cursor, int)
        stmt = stmt.where(GroupEvent.id < before)
    rows = db.execute(stmt.order_by(GroupEvent.id.desc()).limit(limit + 1)).all()
    more = len(rows) > limit
    rows = rows[:limit]
    return GroupFeed(
        items=[
            GroupEventOut(
                id=event.id,
                kind=event.kind,
                actor=PersonOut.of(actor),
                movie=MovieBrief.model_validate(movie) if movie else None,
                created_at=event.created_at,
            )
            for event, actor, movie in rows
        ],
        next_cursor=pagination.encode(rows[-1][0].id) if more else None,
    )
