-- D16: one person may hold more than one role. "role" stays the main role; the extra roles
-- open further portals through the role switcher in the header.
ALTER TABLE "User" ADD COLUMN "extra_roles" "Role"[] NOT NULL DEFAULT ARRAY[]::"Role"[];
