.PHONY: up down docker.up docker.down reset test test.replicas

up docker.up:
	docker compose up --build $(if $(filter yes,$(background)),-d --wait,--abort-on-container-failure)
ifeq ($(background)-$(log),yes-yes)
	docker compose logs -f
endif

down docker.down:
	docker compose down --remove-orphans

reset:
	@test "$(confirm)" = yes || { echo "To delete all wallet data, run make reset confirm=yes"; exit 1; }
	docker compose down --remove-orphans --volumes

test:
	./scripts/test.sh

test.replicas:
	node scripts/replica-check.mjs
