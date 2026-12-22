class AppError(Exception):
    """An expected failure. `code` is stable and used by the UI; `message` is shown to the user."""

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def invalid(code: str, message: str) -> AppError:
    return AppError(400, code, message)


def not_found(what: str) -> AppError:
    return AppError(404, "not_found", f"{what} not found.")


def conflict(code: str, message: str) -> AppError:
    return AppError(409, code, message)
