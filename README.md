# @duckpage/famulus-email

Email for [Famulus](https://github.com/duckpage/famulus) agents: a mailbox the agent reads, an agent session for
each email, a reply from the same mailbox.

## Install

In a Famulus project:

```sh
npx famulus add @duckpage/famulus-email
```

Then fill the `mail:` section of the config and restart:

```yaml
mail:
  host: "imap.example.com"
  username: "agent@example.com"
  password: ""                 # better: MAIL_PASSWORD
  smtp_host: ""                # empty: no replies
```

It needs the core's database (`processing:`).

## Documentation

| | |
|---|---|
| [Usage](docs/usage.md) | what it adds, the default assistant, the `email.received` pipeline |
| [Configuration](docs/configuration.md) | every key and environment variable |
| [Development](docs/development.md) | build and try it from a core build |

## License

Apache-2.0 ([LICENSE](LICENSE)).
