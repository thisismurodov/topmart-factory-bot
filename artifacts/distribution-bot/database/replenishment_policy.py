"""Warehouse preparation follows actual daily sales, not stock targets.

Keep legacy request records/helpers for history and compatibility, but do not
generate or deliver automatic target-deficit requests. This is deliberately not
controlled by deployment environment variables: old service settings must not
silently restore the retired workflow.
"""


def target_requests_enabled():
    return False
