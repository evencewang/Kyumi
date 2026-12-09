import importlib.util
import os
from pathlib import Path
from subprocess import CompletedProcess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("kyumi_trial", Path(__file__).resolve().parents[1] / "try.py")
trial = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trial)
SUPPORTED_ENGINE = CompletedProcess([], 0, stdout="28.0.0\n")


class TryKyumiTests(unittest.TestCase):
    def test_first_launch_initializes_separate_config_before_building(self):
        with TemporaryDirectory() as work:
            directory = Path(work)
            env_file = directory / ".env.try"

            def create_config(command, **kwargs):
                if command[0] == sys.executable:
                    env_file.write_text(f"KYUMI_PUBLIC_URL={trial.ORIGIN}\n")
                return SUPPORTED_ENGINE

            with (
                patch.object(trial, "DIRECTORY", directory),
                patch.object(sys, "argv", ["try.py"]),
                patch.object(trial.subprocess, "run", side_effect=create_config) as run,
            ):
                self.assertEqual(trial.main(), 0)
            self.assertEqual(run.call_count, 4)
            self.assertEqual(run.call_args_list[1].args[0], [
                sys.executable, str(directory / "init.py"), trial.ORIGIN, "--env-file", str(env_file),
            ])
            self.assertFalse((directory / ".env").exists())

    def test_trial_uses_its_own_project_and_ignores_production_settings(self):
        with TemporaryDirectory() as work:
            directory = Path(work)
            env_file = directory / ".env.try"
            env_file.write_text(f"KYUMI_PUBLIC_URL={trial.ORIGIN}\nKYUMI_PUBLIC_URL=https://example.test\n")
            production = directory / ".env"
            production.write_text("POSTGRES_PASSWORD=production-placeholder\n")
            host_env = {
                "PATH": "/usr/bin",
                "DOCKER_CONTEXT": "local",
                "COMPOSE_PROJECT_NAME": "kyumi",
                "KYUMI_PUBLIC_URL": "https://example.com",
                "POSTGRES_PASSWORD": "production-placeholder",
                "SMTP_HOST": "smtp.example.com",
                "SMTP_PASSWORD": "smtp-placeholder",
            }
            with (
                patch.object(trial, "DIRECTORY", directory),
                patch.object(sys, "argv", ["try.py"]),
                patch.dict(os.environ, host_env, clear=True),
                patch.object(trial.subprocess, "run", return_value=SUPPORTED_ENGINE) as run,
            ):
                self.assertEqual(trial.main(), 0)
            self.assertEqual(run.call_count, 3)
            for call in run.call_args_list[1:]:
                command = call.args[0]
                environment = call.kwargs["env"]
                project = environment["KYUMI_TRY_PROJECT"]
                self.assertRegex(project, r"^kyumi-try-[a-f0-9]{12}$")
                self.assertEqual(command[:6], ["docker", "compose", "--env-file", str(env_file),
                                               "--project-name", project])
                self.assertEqual(environment["DOCKER_CONTEXT"], "local")
                self.assertEqual(environment["SMTP_HOST"], "mailpit")
                self.assertEqual(environment["SMTP_PASSWORD"], "")
                self.assertEqual(environment["KYUMI_BLOB_BACKEND"], "file")
                self.assertNotIn("POSTGRES_PASSWORD", environment)
                self.assertEqual(environment["KYUMI_PUBLIC_URL"], trial.ORIGIN)
                self.assertEqual(environment["KYUMI_PUBLIC_HOST"], "localhost")
                self.assertEqual(environment["KYUMI_API_IMAGE"], f"kyumi-api:{project}")
            self.assertEqual(run.call_args_list[1].args[0][-3:], ["-f", "compose.build.yaml", "build"])
            self.assertEqual(run.call_args_list[2].args[0][-3:], ["up", "-d", "--wait"])
            self.assertEqual(production.read_text(), "POSTGRES_PASSWORD=production-placeholder\n")

    def test_different_checkouts_have_different_projects(self):
        projects = set()
        for _ in range(2):
            with TemporaryDirectory() as work:
                directory = Path(work)
                (directory / ".env.try").write_text(f"KYUMI_PUBLIC_URL={trial.ORIGIN}\n")
                with (
                    patch.object(trial, "DIRECTORY", directory),
                    patch.object(sys, "argv", ["try.py", "down"]),
                    patch.object(trial.subprocess, "run") as run,
                ):
                    self.assertEqual(trial.main(), 0)
                projects.add(run.call_args.kwargs["env"]["KYUMI_TRY_PROJECT"])
        self.assertEqual(len(projects), 2)

    def test_older_engines_cannot_start_inbox(self):
        with TemporaryDirectory() as work:
            directory = Path(work)
            with (
                patch.object(trial, "DIRECTORY", directory),
                patch.object(sys, "argv", ["try.py"]),
                patch.object(trial.subprocess, "run", return_value=CompletedProcess([], 0, stdout="27.5.1")) as run,
                self.assertRaises(SystemExit) as error,
            ):
                trial.main()
            self.assertEqual(error.exception.code, 2)
            run.assert_called_once()
            self.assertFalse((directory / ".env.try").exists())

    def test_down_preserves_trial_volumes(self):
        with TemporaryDirectory() as work:
            directory = Path(work)
            (directory / ".env.try").write_text(f"KYUMI_PUBLIC_URL={trial.ORIGIN}\n")
            with (
                patch.object(trial, "DIRECTORY", directory),
                patch.object(sys, "argv", ["try.py", "down"]),
                patch.object(trial.subprocess, "run") as run,
            ):
                self.assertEqual(trial.main(), 0)
            run.assert_called_once()
            self.assertEqual(run.call_args.args[0][-5:], ["-f", "compose.yaml", "-f", "compose.try.yaml", "down"])

    def test_refuses_foreign_trial_config(self):
        with TemporaryDirectory() as work:
            directory = Path(work)
            (directory / ".env.try").write_text("KYUMI_PUBLIC_URL=https://example.com\n")
            with (
                patch.object(trial, "DIRECTORY", directory),
                patch.object(sys, "argv", ["try.py"]),
                patch.object(trial.subprocess, "run") as run,
                self.assertRaises(SystemExit) as error,
            ):
                trial.main()
            self.assertEqual(error.exception.code, 2)
            run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
