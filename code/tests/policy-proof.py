"""Business rules for 64-bit unsigned amounts. No cryptographic assumptions
are proven here. Assumes correct FHE operator semantics and a trusted token."""
import z3 as z


def prove(name, claim, *requires):
    solver = z.Solver()
    solver.add(*requires)
    assert solver.check() == z.sat, "inconsistent assumptions"
    solver.add(z.Not(claim))
    verdict = solver.check()
    if verdict != z.unsat:
        raise RuntimeError(f"{name}: {verdict}")
    print(name, "· negation UNSAT")


print("Z3", z.get_version_string(), "· business arithmetic only")
v, single, daily, prior, actual, best, ceiling = z.BitVecs(
    "request single daily prior actual best ceiling", 64
)
zero = z.BitVecVal(0, 64)
wide = lambda x: z.ZeroExt(1, x)
le, lt = z.ULE, z.ULT
room = z.And(le(prior, daily), le(v, daily - prior))
permitted = z.If(z.And(room, le(v, single)), v, zero)
previous = z.If(z.And(room, v != 0, le(v, single)), v, zero)
spec = z.If(z.And(le(v, single), le(wide(prior) + wide(v), wide(daily))), v, zero)
prove("Removed positive test preserves the selected transfer", permitted == previous)
prove("Remaining room equals widened sum check", permitted == spec)
prove("Tightening below prior freezes new spending", permitted == 0, lt(daily, prior))
# For any compliant return value, including zero on insufficient balance.
bounded = le(actual, permitted)
prove("No counter wrap", wide(prior + actual) == wide(prior) + wide(actual), bounded)
prove("Same-day spend remains bounded", le(prior + actual, daily), bounded, le(prior, daily))
prove("Zero transfer preserves counter", prior + actual == prior, actual == 0)
prove("Partial transfer accrues exactly the returned amount", wide(prior + actual) - wide(prior) == wide(actual), lt(actual, permitted))
# Inductive invariant. Empty book has price 0. Assuming a valid previous minimum,
# the next offer either wins strictly or retains the previous winner and price.
wins = z.And(v != 0, le(v, ceiling), z.Or(best == 0, lt(v, best)))
price = z.If(wins, v, best)
prove("No zero bid wins", z.Not(wins), v == 0)
prove("Tie keeps first supplier", z.Not(wins), best == v)
prove("Award stays within ceiling", le(price, ceiling), le(best, ceiling))
prove("Minimum of eligible prefix and next eligible offer",
      price == z.If(z.Or(best == 0, lt(v, best)), v, best),
      le(best, ceiling), v != 0, le(v, ceiling))
prove("Ineligible offer leaves previous result", price == best, z.Or(v == 0, lt(ceiling, v)))
