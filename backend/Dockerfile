# The base image by digest (the 1.5.10-jammy index), so a re-pushed tag can never move the base layers
# under the converter (add-converter-golden-gate, design Decision 22).
FROM mambaorg/micromamba:1.5.10-jammy@sha256:210b5453f73baf5dce1f72ec269564c11fa6bcc60fa7f4cc8b883e7e3272c6e4

ARG PYTHON_VERSION=3.12
ARG PYTHONOCC_VERSION=7.9.3
# The exact conda builds are pinned too: CAD bundle digests hash the kernel's versions AND builds
# (conda-meta), and OCC.VERSION reports 7.9.0 on 7.9.3, so an unpinned rebuild of either package
# would silently change every bundle. Builds are per platform; BuildKit sets TARGETARCH
# (production runs on X86_64, local dev images on arm64). Bumping them rebuilds every CAD bundle
# (DECISIONS D14). The lab's Python tests run inside the image before the first look (EK13A, card 3.9).
ARG OCCT_VERSION=7.9.3
ARG PYTHONOCC_BUILD_AMD64=all_h56629f0_203
ARG OCCT_BUILD_AMD64=all_hdd625ca_203
ARG PYTHONOCC_BUILD_ARM64=all_h148dfb7_203
ARG OCCT_BUILD_ARM64=all_h6e377b2_203
# The sha256 of deploy/conda-linux-64.lock. The build checks it, and it is the prod-image marker
# KYUMI_CONVERTER_IMAGE that the converter golden gate's regenerate requires; a lock refresh updates it.
ARG CONVERTER_LOCK_SHA256=d9b47b9a2685fadd189975e5502496a99db15d22365b0127fdf556a7ced623d1
ARG TARGETARCH

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    KYUMI_DATA_DIR=/var/data/kyumi \
    KYUMI_CONVERTER_IMAGE=${CONVERTER_LOCK_SHA256}

WORKDIR /app

COPY --chown=$MAMBA_USER:$MAMBA_USER deploy/certs/supabase-prod-ca-2021.crt ./deploy/certs/
RUN echo "700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7  /app/deploy/certs/supabase-prod-ca-2021.crt" | sha256sum -c -

# amd64 (production) installs the locked environment: numpy, TBB and the Python patch level are pinned
# with everything else, and the lock must keep the pinned kernel builds above (checked here). arm64
# (local development images, which never deploy and where the golden gate never makes goldens) keeps
# the kernel-pinned solve.
COPY --chown=$MAMBA_USER:$MAMBA_USER deploy/conda-linux-64.lock /tmp/converter-env/
RUN case "${TARGETARCH:-amd64}" in \
      amd64) echo "${CONVERTER_LOCK_SHA256}  /tmp/converter-env/conda-linux-64.lock" | sha256sum -c - && \
             micromamba install -y -n base -f /tmp/converter-env/conda-linux-64.lock && \
             test -f "${MAMBA_ROOT_PREFIX}/conda-meta/pythonocc-core-${PYTHONOCC_VERSION}-${PYTHONOCC_BUILD_AMD64}.json" && \
             test -f "${MAMBA_ROOT_PREFIX}/conda-meta/occt-${OCCT_VERSION}-${OCCT_BUILD_AMD64}.json" ;; \
      arm64) micromamba install -y -n base -c conda-forge \
               python=${PYTHON_VERSION} \
               "pythonocc-core=${PYTHONOCC_VERSION}=${PYTHONOCC_BUILD_ARM64}" \
               "occt=${OCCT_VERSION}=${OCCT_BUILD_ARM64}" ;; \
      *) echo "No pinned OCC builds for ${TARGETARCH}" >&2; exit 1 ;; \
    esac && \
    micromamba clean --all --yes

# The API's dependencies in a layer of their own, before the application (deploy-cad-conversion-on-ec2,
# design Decision 6): it changes only with pyproject.toml or the constraints, so an application-only
# release reuses it and an instance that holds the image pulls only the application's small layers.
# The same requirement strings `pip install .` resolves, read from [project].dependencies; the
# application follows with --no-deps, its in-tree build output removed in the same layer (as the
# converter's below), and --no-compile: the services import the application from /app/app (the working
# directory comes first on sys.path), so bytecode for its site-packages copy would only grow the layer.
# On amd64 pip may not replace any conda package (deploy/pip-constraints.txt pins each to the lock's
# version, numpy above all, and pip itself stays the lock's); pip check confirms the result.
COPY --chown=$MAMBA_USER:$MAMBA_USER pyproject.toml ./
COPY --chown=$MAMBA_USER:$MAMBA_USER deploy/pip-constraints.txt /tmp/converter-env/
RUN if [ "${TARGETARCH:-amd64}" = amd64 ]; then export PIP_CONSTRAINT=/tmp/converter-env/pip-constraints.txt; fi && \
    micromamba run -n base python -c "import tomllib; print('\n'.join(tomllib.load(open('pyproject.toml', 'rb'))['project']['dependencies']))" > /tmp/requirements.txt && \
    micromamba run -n base python -m pip install -r /tmp/requirements.txt && \
    rm /tmp/requirements.txt

# Verify the actual installed SQLAlchemy/asyncpg TLS contract offline during the image build.
COPY --chown=$MAMBA_USER:$MAMBA_USER scripts/verify_runtime_database_tls.py /tmp/converter-env/
RUN micromamba run -n base python /tmp/converter-env/verify_runtime_database_tls.py

COPY --chown=$MAMBA_USER:$MAMBA_USER README.md ./
COPY --chown=$MAMBA_USER:$MAMBA_USER app ./app
RUN if [ "${TARGETARCH:-amd64}" = amd64 ]; then export PIP_CONSTRAINT=/tmp/converter-env/pip-constraints.txt; fi && \
    micromamba run -n base python -m pip install --no-deps --no-compile . && \
    rm -rf ./build ./kyumi_restapi.egg-info && \
    micromamba run -n base python -m pip check

# The converter (kyumi_cad_service; adopt-cad-converter-source): a regular install from its source
# in packages/kyumi-cad-service/, after the API, so the conversion worker and the geometry query
# children import the converter and measuring code against the pinned kernel above. Only its
# pyproject.toml and package are copied. --no-deps: it declares no dependencies (the kernel comes
# from conda, never pip). The in-tree build output goes in the same layer, and the import check
# prints the converter version, its declared output version (kyumi_cad_service.basis, which the
# API's bundle identity reads: decouple-cad-bundle-identity) and the kernel identity; a failed
# import fails the build.
COPY --chown=$MAMBA_USER:$MAMBA_USER packages/kyumi-cad-service/pyproject.toml ./packages/kyumi-cad-service/
COPY --chown=$MAMBA_USER:$MAMBA_USER packages/kyumi-cad-service/kyumi_cad_service ./packages/kyumi-cad-service/kyumi_cad_service/
RUN micromamba run -n base python -m pip install --no-deps ./packages/kyumi-cad-service && \
    rm -rf ./packages/kyumi-cad-service/build ./packages/kyumi-cad-service/kyumi_cad_service.egg-info && \
    micromamba run -n base python -c "import kyumi_cad_service, kyumi_cad_service.basis as b, kyumi_cad_service.kernel as k; print(kyumi_cad_service.__version__, b.CONVERTER_OUTPUT_VERSION, k.kernel_identity())"

# The converter environment must be the pinned one: CI passes the pin's fingerprint
# (ci/converter-golden.json) as CONVERTER_FINGERPRINT, and a different environment fails the build
# here naming both values. A local build without it prints a notice and passes.
ARG CONVERTER_FINGERPRINT=""
COPY --chown=$MAMBA_USER:$MAMBA_USER scripts/converter_fingerprint.py /tmp/converter-env/
RUN micromamba run -n base python /tmp/converter-env/converter_fingerprint.py --expect "${CONVERTER_FINGERPRINT}"

# The pre-cutover shadow run (per-definition-work-units, design Decision 22) runs this script from the
# branch image through a one-off task: `python -m scripts.shadow_convert_step_sources`.
COPY --chown=$MAMBA_USER:$MAMBA_USER scripts/__init__.py scripts/shadow_convert_step_sources.py scripts/verify_runtime_database_tls.py ./scripts/

USER root
RUN apt-get update && \
    apt-get install -y --no-install-recommends fonts-dejavu-core libpango-1.0-0 libpangoft2-1.0-0 && \
    rm -rf /var/lib/apt/lists/*
RUN mkdir -p /var/data/kyumi /var/lib/storage && chown -R $MAMBA_USER:$MAMBA_USER /var/data /var/lib/storage
USER $MAMBA_USER

EXPOSE 10000

# The server execs directly (harden-service-entrypoints): the entrypoint has already activated the
# base environment, bash only expands ${PORT}, and `exec` replaces it, so the stop signal reaches
# uvicorn and the worker drain can run (`micromamba run` kills its child 3 s after SIGTERM). The
# keep-alive outlives the load balancer's 60 s idle timeout, and requests and open streams still
# running 10 s after SIGTERM are cancelled so the application's own shutdown starts.
CMD ["bash", "-c", "exec /opt/conda/bin/uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-10000} --log-config app/log_config.json --timeout-keep-alive 65 --timeout-graceful-shutdown 10"]
